/**
 * Managed image lifecycle for `dsh-session-images`.
 *
 * Images are model-context state with one compact exception: when compaction
 * replaces a surface span, user-sent images and `show_image` results survive,
 * while `read_image`/other tool images and assistant images do not. Rewind and
 * other non-compaction surface replacements have no exception. A tool-result
 * prune replacement keeps its image blocks and therefore its visible image.
 *
 * The janitor tracks a retained set per Session, reconciles it after shadow
 * events, and deletes stale durable attachments, notes, and inline previews.
 * Shared content-addressed attachments are retained whenever any Session still
 * keeps them. Archived Sessions are scanned with the same rules, so a compacted
 * archived image remains available for restore while rewound history is
 * collected.
 *
 * The user can additionally purge the `show_image` images of archived or
 * deleted Sessions. A per-Session managed index (backfilled from logs at
 * startup) keeps ownership after a Session log is deleted; a purge marker
 * prevents a cleaned archived log from reappearing on the next scan.
 *
 * The stored-session scan is deliberately conservative: if any log cannot be
 * read, attachment deletion stops for the process.
 *
 * Archived Sessions are part of the stored set: DSH archiving only records the
 * id in the Workspace registry and keeps the Session log, so their images,
 * notes, and previews must remain available for a later restore. The log reader
 * walks every concatenated Zstandard frame; reading only the first (header)
 * frame would make an archived Session look like it had no image references.
 *
 * @module dsh-session-images/cleanup
 */

import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'

/** Durable image metadata marker, duplicated to avoid a circular import. */
const META_KIND = 'dsh-session-image'
/** Guard against pathological logs during the stored-session scan. */
const MAX_LOG_BYTES = 64 * 1024 * 1024
/** Persisted per-log extraction cache schema. */
const SCAN_CACHE_VERSION = 3
/** Avoid turning an enormous history into an even larger JSON cache. */
const MAX_SCAN_CACHE_BYTES = 48 * 1024 * 1024

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

const ZSTD_MAGIC = 0xfd2fb528

/**
 * Locate complete Zstandard frames in a concatenated session log. The JSONL
 * backend appends one independently decompressible frame per batch, so reading
 * only the first frame would see the session header and miss every event.
 * Mirrors the frame structure in the DSH persistence backend; any malformed
 * structure rejects so the caller can fail closed instead of attributing a
 * partial log to an empty live set.
 *
 * @param {Buffer} buffer - complete bytes read from a `.zstd` session log.
 * @returns {{ frames: {start: number, end: number}[], tornStart?: number }} frames.
 */
function scanZstdFrames(buffer) {
  const frames = []
  let offset = 0
  while (offset < buffer.length) {
    const start = offset
    if (buffer.length - offset < 4) return { frames, tornStart: start }
    if (buffer.readUInt32LE(offset) !== ZSTD_MAGIC) {
      throw new Error(`invalid Zstandard frame magic at byte ${offset}`)
    }
    offset += 4
    if (offset === buffer.length) return { frames, tornStart: start }
    const descriptor = buffer.readUInt8(offset)
    offset += 1
    if ((descriptor & 24) !== 0) throw new Error(`reserved Zstandard frame-header bit at byte ${offset - 1}`)
    const contentSizeFlag = descriptor >>> 6
    const singleSegment = (descriptor & 32) !== 0
    const checksum = (descriptor & 4) !== 0
    const dictionaryFlag = descriptor & 3
    const dictionaryBytes = dictionaryFlag === 3 ? 4 : dictionaryFlag
    const contentSizeBytes = contentSizeFlag === 0 ? (singleSegment ? 1 : 0) : 1 << contentSizeFlag
    const remainingHeaderBytes = (singleSegment ? 0 : 1) + dictionaryBytes + contentSizeBytes
    if (buffer.length - offset < remainingHeaderBytes) return { frames, tornStart: start }
    offset += remainingHeaderBytes
    for (;;) {
      if (buffer.length - offset < 3) return { frames, tornStart: start }
      const blockHeader = buffer.readUIntLE(offset, 3)
      offset += 3
      const lastBlock = (blockHeader & 1) !== 0
      const blockType = (blockHeader >>> 1) & 3
      const blockSize = blockHeader >>> 3
      if (blockType === 3) throw new Error(`reserved Zstandard block type at byte ${offset - 3}`)
      const payloadBytes = blockType === 1 ? 1 : blockSize
      if (buffer.length - offset < payloadBytes) return { frames, tornStart: start }
      offset += payloadBytes
      if (lastBlock) break
    }
    if (checksum) {
      if (buffer.length - offset < 4) return { frames, tornStart: start }
      offset += 4
    }
    frames.push({ start, end: offset })
  }
  return { frames }
}

function normalizeRef(value) {
  if (!isRecord(value) || typeof value.attachmentId !== 'string' || value.attachmentId === '') return undefined
  return value
}

function parseMeta(value) {
  let meta = value
  if (typeof meta === 'string') {
    try {
      meta = JSON.parse(meta)
    } catch {
      return undefined
    }
  }
  if (!isRecord(meta) || meta.kind !== META_KIND) return undefined
  return meta
}

function addPreview(previews, value) {
  if (typeof value !== 'string' || value === '') return
  const base = basename(value)
  if (/^[A-Za-z0-9._-]+$/u.test(base)) previews.add(base)
}

function addTextPreviews(previews, value) {
  if (typeof value !== 'string' || value === '') return
  for (const match of value.matchAll(/\.dsh-session-images\/inline\/([A-Za-z0-9._-]+)/gu)) {
    previews.add(match[1])
  }
}

/**
 * Extract attachment ids and inline-preview basenames referenced by one event.
 * @param {object} event - Session event.
 * @returns {{ attachments: Set<string>, previews: Set<string> }} referenced ids.
 */
export function collectEventRefs(event) {
  const attachments = new Set()
  const previews = new Set()
  if (!isRecord(event) || !isRecord(event.data)) return { attachments, previews }
  const data = event.data

  const recordRef = (value) => {
    const ref = normalizeRef(value)
    if (ref !== undefined) attachments.add(ref.attachmentId)
  }
  const recordContent = (content) => {
    if (!Array.isArray(content)) return
    for (const block of content) {
      if (!isRecord(block)) continue
      if (block.type === 'image') recordRef(block.attachment)
      if (block.type === 'text') addTextPreviews(previews, block.text)
    }
  }
  const recordMeta = (value) => {
    const meta = parseMeta(value)
    if (meta === undefined) return
    recordRef(meta.attachment)
    addPreview(previews, meta.previewPath)
  }

  recordMeta(data.meta)
  recordRef(data.attachment)
  recordContent(data.content)
  recordContent(data.summary)
  if (isRecord(data.message)) {
    recordContent(data.message.content)
  }
  if (Array.isArray(data.messages)) {
    for (const message of data.messages) if (isRecord(message)) recordContent(message.content)
  }
  // Inbox insertion may be the first durable copy of a user image, before the
  // projected user/message row exists.
  if (Array.isArray(data.inserted)) {
    for (const message of data.inserted) if (isRecord(message)) recordContent(message.content)
  }
  return { attachments, previews }
}

/**
 * Collect every image reference in a raw Session log, including events that
 * compaction, prune, or rewind has shadowed. Those events remain in the log and
 * their attachments remain part of the Session's image history.
 * @param {readonly object[]} events - Session events.
 * @returns {{ attachments: Set<string>, previews: Set<string> }} preserved refs.
 */
export function allRefsFromEvents(events) {
  const attachments = new Set()
  const previews = new Set()
  if (!Array.isArray(events)) return { attachments, previews }
  for (const event of events) {
    if (!isRecord(event)) continue
    const refs = collectEventRefs(event)
    for (const id of refs.attachments) attachments.add(id)
    for (const name of refs.previews) previews.add(name)
  }
  return { attachments, previews }
}

/** Whether one event is a compaction checkpoint replacement. */
function isCompactCheckpointEvent(event) {
  return isRecord(event)
    && isRecord(event.data)
    && isRecord(event.data.source)
    && event.data.source.kind === 'compact-checkpoint'
}

/**
 * Classify shadowed event seqs by cause.
 *
 * `preserved` is the compact exception: user-sent images and `show_image`
 * results removed by a live compaction checkpoint, including nested
 * compactions of an earlier checkpoint. `generalShadowed` is a non-compaction
 * surface replacement (rewind, edited tool result, system prompt rewrite); no
 * image survives it automatically. Tool-result prune replacements keep their
 * image blocks, so they are compaction bookkeeping, not a rewind.
 * @param {readonly object[]} events - Session events.
 * @returns {{ shadowed: Set<number>, preserved: Set<number>, generalShadowed: Set<number> }} shadow state.
 */
export function analyzeShadowState(events) {
  const shadowed = new Set()
  const pruneShadowed = new Set()
  const replacements = []
  if (!Array.isArray(events)) return { shadowed, preserved: new Set(), generalShadowed: new Set() }
  for (const event of events) {
    if (!isRecord(event)) continue
    if (isRecord(event.data) && Array.isArray(event.data.shadowedSeqs)) {
      for (const seq of event.data.shadowedSeqs) {
        if (typeof seq !== 'number') continue
        shadowed.add(seq)
        if (event.type === 'compaction/prune') pruneShadowed.add(seq)
      }
    }
    if (event.surfaceOp !== undefined && event.surfaceOp !== 'append' && Array.isArray(event.sourceEventSeqs)) {
      const sources = event.sourceEventSeqs.filter(seq => typeof seq === 'number')
      for (const seq of sources) shadowed.add(seq)
      replacements.push({
        event,
        seq: typeof event.seq === 'number' ? event.seq : 0,
        sources,
      })
    }
  }
  const checkpoints = []
  const checkpointBySeq = new Map()
  for (const replacement of replacements) {
    if (!isCompactCheckpointEvent(replacement.event)) continue
    const checkpoint = { seq: replacement.seq, shadowed: new Set(replacement.sources) }
    checkpoints.push(checkpoint)
    checkpointBySeq.set(checkpoint.seq, checkpoint)
  }
  const generalShadowed = new Set()
  for (const replacement of replacements) {
    if (isCompactCheckpointEvent(replacement.event)) continue
    const pruneReplacement = replacement.event.type === 'tool/result'
      && replacement.sources.length > 0
      && replacement.sources.every(seq => pruneShadowed.has(seq))
    if (pruneReplacement) continue
    for (const seq of replacement.sources) generalShadowed.add(seq)
  }
  const preserved = new Set()
  const queue = checkpoints.filter(checkpoint => (
    !shadowed.has(checkpoint.seq) && !generalShadowed.has(checkpoint.seq)
  ))
  while (queue.length > 0) {
    const checkpoint = queue.pop()
    for (const seq of checkpoint.shadowed) {
      if (generalShadowed.has(seq)) continue
      preserved.add(seq)
      const nested = checkpointBySeq.get(seq)
      if (nested !== undefined && !generalShadowed.has(nested.seq)) queue.push(nested)
    }
  }
  for (const seq of generalShadowed) preserved.delete(seq)
  return { shadowed, preserved, generalShadowed }
}

function visibilityFor(seq, state) {
  if (state.generalShadowed.has(seq)) return 'hidden'
  if (!state.shadowed.has(seq)) return 'live'
  return state.preserved.has(seq) ? 'preserved' : 'hidden'
}

function showAttachmentFromEvent(event) {
  if (!isRecord(event) || !isRecord(event.data)) return undefined
  if (event.type !== 'tool/result' && event.type !== 'tool/ptc-dispatch') return undefined
  const meta = parseMeta(event.data.meta)
  if (meta === undefined) return undefined
  const attachment = normalizeRef(meta.attachment)
  if (attachment === undefined) return undefined
  return {
    attachment,
    ...(typeof meta.previewPath === 'string' ? { previewPath: meta.previewPath } : {}),
  }
}

function isUserImageEvent(event) {
  if (!isRecord(event) || !isRecord(event.data) || event.type !== 'user/message') return false
  return isRecord(event.data.source) && event.data.source.kind === 'user'
}

/**
 * Every image occurrence in a Session log, regardless of surface state. Used
 * to find what automatic cleanup may delete after the retained set is known.
 * @param {readonly object[]} events - Session events.
 * @returns {object[]} `{ seq, time, source, attachment, previewPath? }` entries.
 */
export function imageEntriesFromEvents(events) {
  const out = []
  if (!Array.isArray(events)) return out
  const recordContent = (content, source, seq, time) => {
    if (!Array.isArray(content)) return
    for (const block of content) {
      if (!isRecord(block) || block.type !== 'image') continue
      const attachment = normalizeRef(block.attachment)
      if (attachment === undefined) continue
      out.push({ seq, time, source, attachment })
    }
  }
  for (const event of events) {
    if (!isRecord(event) || !isRecord(event.data)) continue
    const data = event.data
    const seq = typeof event.seq === 'number' ? event.seq : 0
    const time = typeof event.time === 'number' ? event.time : 0
    const shown = showAttachmentFromEvent(event)
    if (shown !== undefined) {
      out.push({ seq, time, source: 'shown', ...shown })
      continue
    }
    switch (event.type) {
      case 'tool/result':
        if (isRecord(data.message)) recordContent(data.message.content, 'tool', seq, time)
        break
      case 'tool/ptc-dispatch':
        recordContent(data.content, 'tool', seq, time)
        break
      case 'user/message': {
        const source = isRecord(data.source) && data.source.kind === 'user' ? 'user' : 'other'
        recordContent(data.content, source, seq, time)
        break
      }
      case 'assistant/message':
        if (isRecord(data.message)) recordContent(data.message.content, 'assistant', seq, time)
        break
      // Inbox rows are pending/projected copies, not surface ownership. Their
      // durable user/message projection supplies the authoritative entry; an
      // inbox-only upload is deliberately left alone by automatic cleanup.
      default:
        break
    }
  }
  return out
}

/**
 * Image attachments that no longer survive the context lifecycle, grouped by
 * attachment id so one file is deleted once. Preview paths are kept for show
 * images even when the same attachment appears in several rows.
 * @param {readonly object[]} events - Session events.
 * @param {{ attachments: Set<string>, previews: Set<string> }} retained - refs that survive.
 * @returns {object[]} `{ attachment, previews }` stale entries.
 */
export function staleImageEntriesFromEvents(events, retained) {
  const stale = new Map()
  for (const entry of imageEntriesFromEvents(events)) {
    const attachmentId = entry.attachment.attachmentId
    if (retained.attachments.has(attachmentId)) continue
    let item = stale.get(attachmentId)
    if (item === undefined) {
      item = { attachment: entry.attachment, previews: [] }
      stale.set(attachmentId, item)
    }
    if (typeof entry.previewPath === 'string' && !item.previews.includes(entry.previewPath)) {
      item.previews.push(entry.previewPath)
    }
  }
  return [...stale.values()]
}

/**
 * Refs that survive the current context lifecycle. Live events contribute
 * everything; compact-preserved events contribute only user uploads and
 * show_image results. Read/tool images in a compacted span do not survive.
 * @param {readonly object[]} events - Session events.
 * @param {ReturnType<typeof analyzeShadowState>} [state] - optional precomputed state.
 * @returns {{ attachments: Set<string>, previews: Set<string> }} retained refs.
 */
export function retainedRefsFromEvents(events, state = analyzeShadowState(events)) {
  const retained = emptyLive()
  if (!Array.isArray(events)) return retained
  for (const event of events) {
    if (!isRecord(event)) continue
    const seq = typeof event.seq === 'number' ? event.seq : 0
    const visibility = visibilityFor(seq, state)
    if (visibility === 'hidden') continue
    if (visibility === 'live') {
      // Inbox rows are not surface nodes: they remain in the log after the
      // projected user/message is compacted or rewound, so they cannot be an
      // independent ownership source. Automatic deletion deliberately ignores
      // inbox-only uploads; the user/message projection owns the image.
      if (event.type !== 'agent/inbox/spliced') mergeLive(retained, collectEventRefs(event))
      continue
    }
    if (isUserImageEvent(event)) {
      mergeLive(retained, collectEventRefs(event))
      continue
    }
    const shown = showAttachmentFromEvent(event)
    if (shown === undefined) continue
    retained.attachments.add(shown.attachment.attachmentId)
    if (shown.previewPath !== undefined) addPreview(retained.previews, shown.previewPath)
  }
  return retained
}

/**
 * Every show_image result in a Session log, regardless of surface state.
 * @param {readonly object[]} events - Session events.
 * @returns {object[]} `{ seq, attachmentId, attachment, previewPath }` entries.
 */
export function showImageRefs(events) {
  const out = []
  if (!Array.isArray(events)) return out
  for (const event of events) {
    if (!isRecord(event) || !isRecord(event.data)) continue
    // PTC dispatch rows are not surface events themselves and may be retained
    // by a live parent tool result; deleting them would race the parent. Only
    // native show_image tool results are managed by the attachment janitor.
    if (event.type !== 'tool/result') continue
    const meta = parseMeta(event.data.meta)
    if (meta === undefined) continue
    const attachment = normalizeRef(meta.attachment)
    if (attachment === undefined) continue
    out.push({
      seq: event.seq,
      attachmentId: attachment.attachmentId,
      attachment,
      ...(typeof event.time === 'number' && Number.isFinite(event.time) ? { time: event.time } : {}),
      ...(typeof meta.previewPath === 'string' ? { previewPath: meta.previewPath } : {}),
    })
  }
  return out
}

function contentText(value) {
  if (!Array.isArray(value)) return undefined
  for (const block of value) {
    if (!isRecord(block) || block.type !== 'text' || typeof block.text !== 'string') continue
    const text = block.text.replace(/\s+/gu, ' ').trim()
    if (text !== '') return text
  }
  return undefined
}

/**
 * Derive a human-readable Session label from its log without relying on a
 * title event. Archived Sessions keep only the log, so the first user prompt is
 * the most reliable identifying text available for the cleanup list.
 * @param {readonly object[]} events - Session events.
 * @returns {string|undefined} short label.
 */
export function sessionTitleFromEvents(events) {
  if (!Array.isArray(events)) return undefined
  let text
  for (const event of events) {
    if (!isRecord(event) || !isRecord(event.data)) continue
    if (event.type === 'user/message') text = contentText(event.data.content)
    else if (event.type === 'agent/inbox/spliced' && Array.isArray(event.data.inserted)) {
      for (const message of event.data.inserted) {
        if (!isRecord(message) || message.role !== 'user') continue
        text = contentText(message.content)
        if (text !== undefined) break
      }
    }
    if (text !== undefined) break
  }
  if (text === undefined) return undefined
  return text.length > 120 ? `${text.slice(0, 119)}…` : text
}

function emptyLive() {
  return { attachments: new Set(), previews: new Set() }
}

function mergeLive(target, source) {
  for (const id of source.attachments) target.attachments.add(id)
  for (const name of source.previews) target.previews.add(name)
}

function cleanupError(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}

function managedFileName(sessionId) {
  return `${createHash('sha256').update(sessionId, 'utf8').digest('hex')}.json`
}

async function writeTextAtomic(file, text) {
  await mkdir(dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
  await writeFile(temp, text, 'utf8')
  try {
    await rename(temp, file)
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {})
    throw error
  }
}

async function writeJsonAtomic(file, value) {
  await writeTextAtomic(file, JSON.stringify(value, null, 2))
}

function normalizeManagedImage(value) {
  if (!isRecord(value) || !isRecord(value.attachment)) return undefined
  const attachment = normalizeRef(value.attachment)
  if (attachment === undefined) return undefined
  return {
    attachment,
    ...(typeof value.path === 'string' ? { path: value.path } : {}),
    ...(typeof value.previewPath === 'string' ? { previewPath: value.previewPath } : {}),
    ...(typeof value.time === 'number' && Number.isFinite(value.time) ? { time: value.time } : {}),
  }
}

function normalizeManagedDoc(value) {
  if (!isRecord(value) || value.version !== 1 || typeof value.sessionId !== 'string') return undefined
  if (!isRecord(value.images)) return undefined
  const images = Object.create(null)
  for (const [attachmentId, image] of Object.entries(value.images)) {
    if (typeof attachmentId !== 'string' || attachmentId === '') continue
    const normalized = normalizeManagedImage(image)
    if (normalized === undefined || normalized.attachment.attachmentId !== attachmentId) continue
    images[attachmentId] = normalized
  }
  return {
    version: 1,
    sessionId: value.sessionId,
    ...(typeof value.cwd === 'string' ? { cwd: value.cwd } : {}),
    ...(typeof value.title === 'string' && value.title !== '' ? { title: value.title } : {}),
    ...(typeof value.createdAt === 'number' && Number.isFinite(value.createdAt) ? { createdAt: value.createdAt } : {}),
    images,
  }
}

/**
 * Build the image-lifecycle janitor. It reconciles image refs after surface
 * mutations (compact keeps user/show images, rewind cleans everything) and
 * performs explicit archived/deleted cleanup.
 * @param {object} options - injectable dependencies.
 * @param {object} options.ctx - host context with `sessions` and `attachments`.
 * @param {object} options.notesStore - Session notes store with `set`.
 * @param {string} [options.home] - DSH home for attachment/log discovery.
 * @param {() => number} [options.now] - clock override.
 * @param {object} [options.logger] - optional logger.
 * @param {object|(() => object|undefined)} [options.workspaceRegistry] - archive id source.
 * @returns {object} janitor API.
 */
export function createImageJanitor({
  ctx,
  notesStore,
  home = process.env.DSH_HOME || join(homedir(), '.dsh'),
  now = Date.now,
  logger,
  workspaceRegistry,
}) {
  // Refs that survive the current context lifecycle. For an active Session this
  // is seeded from its log and then kept current by observe/reconcile.
  const liveBySession = new Map()
  const seededSessions = new Set()
  const storedBySession = new Map()
  const storedImagesBySession = new Map()
  const timers = new Map()
  const inFlight = new Map()
  const managedWrites = new Map()
  const attachmentsRoot = resolve(home, 'attachments', 'v1', 'objects')
  const sessionsRoot = resolve(home, 'sessions')
  const managedRoot = resolve(home, 'storages', 'session-images', 'managed')
  const purgedFile = resolve(home, 'storages', 'session-images', 'purged.json')
  const scanCacheFile = resolve(home, 'storages', 'session-images', 'scan-cache.json')
  const purgedSessions = new Set()
  const storedOrphans = []
  let purgedReady
  let purgedWrite = Promise.resolve()
  let storedReady
  let storedOk = true
  let maintenance = false
  let globalLiveCache

  function invalidateGlobalLive() {
    globalLiveCache = undefined
  }

  function globalLive() {
    if (globalLiveCache !== undefined) return globalLiveCache
    const live = emptyLive()
    for (const value of liveBySession.values()) mergeLive(live, value)
    // For an open Session its current retained set is authoritative. A stale
    // stored snapshot from before it became active must not keep rewound
    // images alive.
    for (const [id, value] of storedBySession) {
      if (!liveBySession.has(id)) mergeLive(live, value)
    }
    globalLiveCache = live
    return live
  }

  function log(message, error) {
    if (error === undefined) logger?.warn?.(`dsh-session-images cleanup: ${message}`)
    else logger?.warn?.(`dsh-session-images cleanup: ${message}`, error)
  }

  function enqueueManaged(sessionId, task) {
    const previous = managedWrites.get(sessionId) ?? Promise.resolve()
    const run = previous.then(task, task)
    const tail = run.then(() => undefined, () => undefined)
    managedWrites.set(sessionId, tail)
    void tail.finally(() => {
      if (managedWrites.get(sessionId) === tail) managedWrites.delete(sessionId)
    })
    return run
  }

  async function ensurePurged() {
    if (purgedReady === undefined) {
      purgedReady = (async () => {
        let raw
        try {
          raw = await readFile(purgedFile, 'utf8')
        } catch (error) {
          if (error !== null && typeof error === 'object' && error.code === 'ENOENT') return
          throw error
        }
        let parsed
        try {
          parsed = JSON.parse(raw)
        } catch {
          return
        }
        if (!isRecord(parsed) || parsed.version !== 1 || !Array.isArray(parsed.sessionIds)) return
        for (const id of parsed.sessionIds) if (typeof id === 'string') purgedSessions.add(id)
      })()
    }
    return purgedReady
  }

  function markPurged(sessionId) {
    purgedSessions.add(sessionId)
    purgedWrite = purgedWrite.then(() => writeJsonAtomic(purgedFile, {
      version: 1,
      sessionIds: [...purgedSessions].sort(),
    })).catch((error) => {
      log(`purged-session marker could not be written for ${sessionId}`, error)
    })
    return purgedWrite
  }

  async function readManagedDoc(sessionId) {
    let raw
    try {
      raw = await readFile(join(managedRoot, managedFileName(sessionId)), 'utf8')
    } catch (error) {
      if (error !== null && typeof error === 'object' && error.code === 'ENOENT') return undefined
      throw error
    }
    let parsed
    try {
      parsed = JSON.parse(raw)
    } catch {
      throw new Error(`managed image index for "${sessionId}" is corrupt`)
    }
    const doc = normalizeManagedDoc(parsed)
    if (doc === undefined || doc.sessionId !== sessionId) {
      throw new Error(`managed image index for "${sessionId}" has an unexpected shape`)
    }
    return doc
  }

  async function listManagedDocs() {
    const docs = []
    let entries
    try {
      entries = await readdir(managedRoot, { withFileTypes: true })
    } catch (error) {
      if (error !== null && typeof error === 'object' && error.code === 'ENOENT') return docs
      throw error
    }
    for (const entry of entries) {
      if (!entry.isFile() || !/^[a-f0-9]{64}\.json$/u.test(entry.name)) continue
      let raw
      try {
        raw = await readFile(join(managedRoot, entry.name), 'utf8')
        const doc = normalizeManagedDoc(JSON.parse(raw))
        if (doc !== undefined) docs.push(doc)
      } catch (error) {
        log(`managed image index "${entry.name}" could not be read`, error)
      }
    }
    return docs
  }

  async function removeManagedDoc(sessionId) {
    return enqueueManaged(sessionId, async () => {
      await rm(join(managedRoot, managedFileName(sessionId)), { force: true })
    })
  }

  async function mergeManagedRefs(sessionId, cwd, refs, info = {}) {
    if (typeof sessionId !== 'string' || sessionId === '' || !Array.isArray(refs) || refs.length === 0) return
    if (purgedSessions.has(sessionId)) return
    try {
      await enqueueManaged(sessionId, async () => {
        let doc
        try {
          doc = await readManagedDoc(sessionId)
        } catch (error) {
          log(`managed image index for "${sessionId}" could not be backfilled`, error)
          return
        }
        if (doc === undefined) {
          doc = { version: 1, sessionId, images: Object.create(null) }
        }
        let changed = false
        if (typeof cwd === 'string' && cwd !== '' && doc.cwd !== cwd) {
          doc.cwd = cwd
          changed = true
        }
        if (typeof info.title === 'string' && info.title !== '' && doc.title !== info.title) {
          doc.title = info.title
          changed = true
        }
        if (typeof info.createdAt === 'number' && Number.isFinite(info.createdAt) && doc.createdAt !== info.createdAt) {
          doc.createdAt = info.createdAt
          changed = true
        }
        for (const ref of refs) {
          if (!isRecord(ref) || typeof ref.attachmentId !== 'string') continue
          if (doc.images[ref.attachmentId] !== undefined) continue
          doc.images[ref.attachmentId] = {
            attachment: ref.attachment,
            ...(typeof ref.previewPath === 'string' ? { previewPath: ref.previewPath } : {}),
          }
          changed = true
        }
        if (changed) await writeJsonAtomic(join(managedRoot, managedFileName(sessionId)), doc)
      })
    } catch (error) {
      log(`managed image index for "${sessionId}" could not be backfilled`, error)
    }
  }

  function recordImage(record) {
    if (!isRecord(record) || typeof record.sessionId !== 'string' || record.sessionId === '') return Promise.resolve()
    const attachment = normalizeRef(record.attachment)
    if (attachment === undefined) return Promise.resolve()
    return enqueueManaged(record.sessionId, async () => {
      let doc
      try {
        doc = await readManagedDoc(record.sessionId)
      } catch (error) {
        log(`managed image index for "${record.sessionId}" could not be updated`, error)
        return
      }
      if (doc === undefined) {
        doc = { version: 1, sessionId: record.sessionId, images: Object.create(null) }
      }
      if (typeof record.cwd === 'string' && record.cwd !== '') doc.cwd = record.cwd
      if (typeof record.title === 'string' && record.title !== '') doc.title = record.title
      if (typeof record.createdAt === 'number' && Number.isFinite(record.createdAt)) doc.createdAt = record.createdAt
      doc.images[attachment.attachmentId] = {
        attachment,
        ...(typeof record.path === 'string' ? { path: record.path } : {}),
        ...(typeof record.previewPath === 'string' ? { previewPath: record.previewPath } : {}),
        ...(typeof record.time === 'number' && Number.isFinite(record.time) ? { time: record.time } : {}),
      }
      await writeJsonAtomic(join(managedRoot, managedFileName(record.sessionId)), doc)
    })
  }

  function archivedSessionIds() {
    let registry
    try {
      registry = typeof workspaceRegistry === 'function' ? workspaceRegistry() : workspaceRegistry
    } catch {
      return { ids: new Set(), available: false }
    }
    if (!isRecord(registry)) return { ids: new Set(), available: false }
    try {
      const value = registry.archivedSessionIds
      if (!Array.isArray(value)) return { ids: new Set(), available: false }
      return { ids: new Set(value.filter(id => typeof id === 'string')), available: true }
    } catch {
      return { ids: new Set(), available: false }
    }
  }

  async function readLogEvents(file) {
    const bytes = await readFile(file)
    if (bytes.byteLength > MAX_LOG_BYTES) throw new Error(`session log exceeds ${MAX_LOG_BYTES} bytes`)
    let text
    if (file.endsWith('.zstd')) {
      const { frames, tornStart } = scanZstdFrames(bytes)
      if (tornStart !== undefined) throw new Error(`incomplete Zstandard frame at byte ${tornStart}`)
      if (frames.length === 0) throw new Error('empty Zstandard session log')
      const chunks = frames.map(frame => zstdDecompressSync(bytes.subarray(frame.start, frame.end)))
      text = Buffer.concat(chunks).toString('utf8')
    } else {
      text = bytes.toString('utf8')
    }
    const events = []
    for (const line of text.split('\n')) {
      if (line.trim() === '') continue
      const event = JSON.parse(line)
      if (!isRecord(event)) throw new Error('session log line is not an object')
      events.push(event)
    }
    return events
  }

  function liveFromCache(value) {
    if (!isRecord(value) || !Array.isArray(value.attachments) || !Array.isArray(value.previews)) return undefined
    const attachments = new Set()
    const previews = new Set()
    for (const id of value.attachments) if (typeof id === 'string' && id !== '') attachments.add(id)
    for (const name of value.previews) {
      if (typeof name !== 'string' || !/^[A-Za-z0-9._-]+$/u.test(name)) continue
      previews.add(name)
    }
    return { attachments, previews }
  }

  function staleFromCache(value) {
    if (!Array.isArray(value)) return undefined
    const stale = []
    for (const item of value) {
      if (!isRecord(item)) return undefined
      const attachment = normalizeRef(item.attachment)
      if (attachment === undefined) return undefined
      const previews = Array.isArray(item.previews)
        ? item.previews.filter(preview => typeof preview === 'string' && preview !== '')
        : []
      stale.push({ attachment, previews })
    }
    return stale
  }

  function refsFromCache(value) {
    if (!Array.isArray(value)) return undefined
    const refs = []
    for (const ref of value) {
      if (!isRecord(ref)) return undefined
      const attachment = normalizeRef(ref.attachment)
      if (attachment === undefined) return undefined
      refs.push({
        seq: typeof ref.seq === 'number' && Number.isFinite(ref.seq) ? ref.seq : 0,
        attachmentId: attachment.attachmentId,
        attachment,
        ...(typeof ref.time === 'number' && Number.isFinite(ref.time) ? { time: ref.time } : {}),
        ...(typeof ref.previewPath === 'string' ? { previewPath: ref.previewPath } : {}),
      })
    }
    return refs
  }

  async function readScanCache() {
    try {
      const info = await stat(scanCacheFile)
      if (!info.isFile() || info.size > MAX_SCAN_CACHE_BYTES) return new Map()
    } catch (error) {
      if (error !== null && typeof error === 'object' && error.code === 'ENOENT') return new Map()
      log('scan cache could not be read', error)
      return new Map()
    }
    let raw
    try {
      raw = await readFile(scanCacheFile, 'utf8')
    } catch (error) {
      log('scan cache could not be read', error)
      return new Map()
    }
    let parsed
    try {
      parsed = JSON.parse(raw)
    } catch {
      return new Map()
    }
    if (!isRecord(parsed) || parsed.version !== SCAN_CACHE_VERSION || !isRecord(parsed.sessions)) return new Map()
    const cache = new Map()
    for (const [sessionId, value] of Object.entries(parsed.sessions)) {
      if (typeof sessionId !== 'string' || sessionId === '' || !isRecord(value)) continue
      if (typeof value.file !== 'string' || typeof value.size !== 'number' || !Number.isFinite(value.size)
        || typeof value.mtimeMs !== 'number' || !Number.isFinite(value.mtimeMs)) continue
      const refs = refsFromCache(value.refs)
      const retained = liveFromCache(value.retained)
      const protectedLive = liveFromCache(value.protected)
      const stale = staleFromCache(value.stale)
      if (refs === undefined || retained === undefined || protectedLive === undefined || stale === undefined) continue
      cache.set(sessionId, {
        file: value.file,
        size: value.size,
        mtimeMs: value.mtimeMs,
        cwd: typeof value.cwd === 'string' ? value.cwd : undefined,
        title: typeof value.title === 'string' ? value.title : undefined,
        createdAt: typeof value.createdAt === 'number' && Number.isFinite(value.createdAt) ? value.createdAt : undefined,
        refs,
        retained,
        protectedLive,
        stale,
      })
    }
    return cache
  }

  function analysisToCache(analysis, file, info) {
    return {
      file,
      size: info.size,
      mtimeMs: info.mtimeMs,
      ...(analysis.cwd === undefined ? {} : { cwd: analysis.cwd }),
      ...(analysis.title === undefined ? {} : { title: analysis.title }),
      ...(analysis.createdAt === undefined ? {} : { createdAt: analysis.createdAt }),
      refs: analysis.refs,
      retained: {
        attachments: [...analysis.retained.attachments],
        previews: [...analysis.retained.previews],
      },
      protected: {
        attachments: [...analysis.protectedLive.attachments],
        previews: [...analysis.protectedLive.previews],
      },
      stale: analysis.stale,
    }
  }

  async function writeScanCache(entries) {
    let refs = 0
    for (const entry of Object.values(entries)) {
      refs += entry.refs.length + entry.retained.attachments.length
        + entry.protected.attachments.length + entry.stale.length
    }
    // Rough pre-serialization guard so an extreme history cannot allocate a
    // huge string only to discard it after the byte-size check.
    if (refs > 400_000) {
      log('scan cache skipped because the extraction state is too large')
      return
    }
    let payload
    try {
      payload = JSON.stringify({ version: SCAN_CACHE_VERSION, sessions: entries }, null, 2)
    } catch {
      return
    }
    if (Buffer.byteLength(payload, 'utf8') > MAX_SCAN_CACHE_BYTES) {
      log('scan cache skipped because it exceeds the size limit')
      return
    }
    try {
      await writeTextAtomic(scanCacheFile, payload)
    } catch (error) {
      log('scan cache could not be written', error)
    }
  }

  function analyzeEvents(events) {
    const header = events.find(event => event.type === 'session')
    const cwd = isRecord(header) && typeof header.cwd === 'string' ? header.cwd : undefined
    const createdAt = isRecord(header) && typeof header.createdAt === 'number' && Number.isFinite(header.createdAt)
      ? header.createdAt
      : undefined
    const refs = showImageRefs(events)
    const showSeqs = new Set(refs.map(ref => ref.seq))
    const state = analyzeShadowState(events)
    const retained = retainedRefsFromEvents(events, state)
    return {
      cwd,
      createdAt,
      title: sessionTitleFromEvents(events),
      refs,
      retained,
      protectedLive: allRefsFromEvents(events.filter(event => !showSeqs.has(event.seq))),
      stale: staleImageEntriesFromEvents(events, retained),
    }
  }

  async function scanStoredSessions({ backfill = true } = {}) {
    await ensurePurged()
    invalidateGlobalLive()
    const archive = archivedSessionIds()
    const active = new Set((ctx.sessions?.list?.() ?? []).map(session => session.id))
    let entries
    try {
      entries = await readdir(sessionsRoot, { recursive: true, withFileTypes: true })
    } catch (error) {
      if (error !== null && typeof error === 'object' && error.code === 'ENOENT') {
        await writeScanCache(Object.create(null))
        return
      }
      storedOk = false
      log('stored-session scan skipped', error)
      return
    }
    const cachedSessions = await readScanCache()
    const nextCache = Object.create(null)
    let processed = 0
    for (const entry of entries) {
      if (!entry.isFile() || !/^session\.v\d+\.jsonl(?:\.zstd)?$/u.test(entry.name)) continue
      const file = join(entry.parentPath, entry.name)
      const sessionId = basename(dirname(file))
      if (active.has(sessionId)) continue
      try {
        const info = await stat(file)
        const cached = cachedSessions.get(sessionId)
        let analysis
        if (cached !== undefined
          && cached.file === file
          && cached.size === info.size
          && Math.trunc(cached.mtimeMs) === Math.trunc(info.mtimeMs)) {
          analysis = {
            cwd: cached.cwd,
            title: cached.title,
            createdAt: cached.createdAt,
            refs: cached.refs,
            retained: cached.retained,
            protectedLive: cached.protectedLive,
            stale: cached.stale,
          }
        } else {
          analysis = analyzeEvents(await readLogEvents(file))
        }
        const { cwd, title, createdAt, refs } = analysis
        // This Session is no longer active: its freshly scanned stored set is
        // authoritative. Drop the old live snapshot so it cannot mask a rewind
        // that happened while the Session was closing.
        liveBySession.delete(sessionId)
        seededSessions.delete(sessionId)
        invalidateGlobalLive()
        const purged = purgedSessions.has(sessionId)
        // A purged archived Session still owns non-show_image attachments and
        // text/preview references. Keep those, but drop the show_image result
        // rows already removed by the manual cleanup.
        const preserved = purged ? analysis.protectedLive : analysis.retained
        storedBySession.set(sessionId, preserved)
        if (!purged) {
          // Only archived Sessions need their raw show_image refs retained for
          // the cleanup UI. Stale rows are omitted because startup/automatic
          // cleanup has already removed those attachments; compact-preserved
          // rows stay because they still exist and the user may clean them.
          if (archive.ids.has(sessionId)) {
            storedImagesBySession.set(sessionId, {
              cwd,
              title,
              createdAt,
              refs: refs.filter(ref => analysis.retained.attachments.has(ref.attachmentId)),
              protectedLive: analysis.protectedLive,
            })
          }
          if (backfill) await mergeManagedRefs(sessionId, cwd, refs, { title, createdAt })
          for (const item of analysis.stale) {
            storedOrphans.push({
              sessionId,
              cwd,
              attachment: item.attachment,
              previews: item.previews,
            })
          }
        }
        nextCache[sessionId] = analysisToCache(analysis, file, info)
      } catch (error) {
        storedOk = false
        log(`stored Session "${sessionId}" could not be scanned; manual attachment cleanup disabled`, error)
      }
      processed += 1
      if (processed % 16 === 0) await new Promise(resolve => setImmediate(resolve))
    }
    await writeScanCache(nextCache)
  }

  async function refreshStoredSessions({ backfill = false } = {}) {
    storedBySession.clear()
    storedImagesBySession.clear()
    storedOrphans.length = 0
    storedOk = true
    invalidateGlobalLive()
    await scanStoredSessions({ backfill })
  }

  async function deleteAttachment(attachment) {
    if (!storedOk) return false
    let hostPath
    try {
      hostPath = ctx.attachments.imageHostPath(attachment)
    } catch {
      return false
    }
    if (typeof hostPath !== 'string' || hostPath === '') return false
    const target = resolve(hostPath)
    const rel = relative(attachmentsRoot, target)
    if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return false
    try {
      await rm(target, { force: true })
      return true
    } catch (error) {
      log(`attachment cleanup failed for ${attachment.attachmentId}`, error)
      return false
    }
  }

  async function deletePreviewIn(cwd, previewPath, livePreviews) {
    if (!storedOk || typeof cwd !== 'string' || cwd === '') return false
    const dir = resolve(cwd, '.dsh-session-images', 'inline')
    const name = basename(previewPath)
    if (!/^[A-Za-z0-9._-]+$/u.test(name) || livePreviews.has(name)) return false
    try {
      await rm(join(dir, name), { force: true })
      return true
    } catch {
      return false
    }
  }

  /**
   * Prime Sessions opened after startup (for example a fork) before any
   * destructive decision. Their inherited images can share attachments with
   * Sessions being reconciled, so an unreadable new Session must stop deletion
   * for this pass.
   */
  function primeNewActiveSessions() {
    let complete = true
    for (const session of ctx.sessions?.list?.() ?? []) {
      if (!isRecord(session) || typeof session.id !== 'string' || seededSessions.has(session.id)) continue
      try {
        const events = typeof session.snapshotEvents === 'function' ? session.snapshotEvents() : undefined
        if (!Array.isArray(events)) {
          complete = false
          continue
        }
        liveBySession.set(session.id, retainedRefsFromEvents(events))
        seededSessions.add(session.id)
        invalidateGlobalLive()
      } catch (error) {
        complete = false
        log(`active Session "${session.id}" could not be primed`, error)
      }
    }
    return complete
  }

  async function reconcile(session) {
    if (maintenance) return
    if (!isRecord(session) || typeof session.id !== 'string') return
    if (!primeNewActiveSessions()) return
    if (storedReady === undefined) await ensureStoredScan(false)
    else await storedReady
    let events
    try {
      events = session.snapshotEvents()
    } catch (error) {
      log(`snapshot read failed for ${session.id}`, error)
      return
    }
    const retained = retainedRefsFromEvents(events)
    liveBySession.set(session.id, retained)
    invalidateGlobalLive()
    const global = globalLive()
    const stale = staleImageEntriesFromEvents(events, retained)
    if (stale.length > 0) {
      try {
        await clearNotes(session.id, stale.map(item => item.attachment.attachmentId))
      } catch (error) {
        log(`note cleanup failed for ${session.id}`, error)
      }
    }
    const cwd = isRecord(session.header) && typeof session.header.cwd === 'string'
      ? session.header.cwd
      : undefined
    for (const item of stale) {
      for (const previewPath of item.previews) {
        await deletePreviewIn(cwd, previewPath, global.previews)
      }
      if (!global.attachments.has(item.attachment.attachmentId)) {
        await deleteAttachment(item.attachment)
      }
    }
  }

  function schedule(session, delay = 80) {
    if (!isRecord(session) || typeof session.id !== 'string') return
    const running = inFlight.get(session.id)
    if (running !== undefined) {
      timers.set(session.id, { session, delay })
      return
    }
    const previous = timers.get(session.id)
    if (previous !== undefined) clearTimeout(previous.timer)
    const timer = setTimeout(() => {
      timers.delete(session.id)
      const task = reconcile(session)
        .catch(error => log(`reconcile failed for ${session.id}`, error))
        .finally(() => {
          inFlight.delete(session.id)
          const pending = timers.get(session.id)
          if (pending !== undefined) schedule(pending.session, pending.delay)
        })
      inFlight.set(session.id, task)
    }, delay)
    timers.set(session.id, { session, delay, timer })
  }

  /**
   * Keep the retained set current. A normal append contributes its refs; a
   * surface replacement schedules a full reconcile, because only then can the
   * compact exception and the rewind/read-image cleanup be decided together.
   */
  function observe(session, event) {
    if (!isRecord(session) || typeof session.id !== 'string' || !isRecord(event)) return
    const shadowing = (event.surfaceOp !== undefined && event.surfaceOp !== 'append')
      || event.type === 'compaction/summary'
      || event.type === 'compaction/prune'
    if (shadowing) {
      schedule(session)
      return
    }
    const refs = collectEventRefs(event)
    if (refs.attachments.size === 0 && refs.previews.size === 0) return
    let known = liveBySession.get(session.id)
    if (known === undefined) {
      known = emptyLive()
      liveBySession.set(session.id, known)
    }
    mergeLive(known, refs)
    invalidateGlobalLive()
  }

  async function cleanStoredOrphans() {
    if (!storedOk) return
    const global = globalLive()
    const notesBySession = new Map()
    for (const orphan of storedOrphans) {
      const ids = notesBySession.get(orphan.sessionId) ?? []
      ids.push(orphan.attachment.attachmentId)
      notesBySession.set(orphan.sessionId, ids)
    }
    for (const [sessionId, attachmentIds] of notesBySession) {
      await clearNotes(sessionId, attachmentIds).catch(() => {})
    }
    for (const orphan of storedOrphans) {
      for (const previewPath of orphan.previews) {
        await deletePreviewIn(orphan.cwd, previewPath, global.previews)
      }
      if (!global.attachments.has(orphan.attachment.attachmentId)) {
        await deleteAttachment(orphan.attachment)
      }
    }
    storedOrphans.length = 0
  }

  async function flushManagedWrites() {
    if (managedWrites.size > 0) await Promise.allSettled([...managedWrites.values()])
  }

  async function clearNotes(sessionId, attachmentIds) {
    if (attachmentIds.length === 0) return
    // One read/write for the whole Session instead of one sidecar rewrite per
    // image. The fallback keeps older Hosts (and test doubles) working.
    if (typeof notesStore.deleteMany === 'function') {
      await notesStore.deleteMany(sessionId, attachmentIds)
      return
    }
    for (const attachmentId of attachmentIds) await notesStore.set(sessionId, attachmentId, '')
  }

  async function collectCleanupTargets() {
    await flushManagedWrites()
    const active = new Set((ctx.sessions?.list?.() ?? []).map(session => session.id))
    const archive = archivedSessionIds()
    const docs = new Map()
    for (const doc of await listManagedDocs()) docs.set(doc.sessionId, doc)
    const storedIds = new Set(storedBySession.keys())
    const skippedActive = [...archive.ids].filter(id => active.has(id)).length
    const archivedTargets = []
    for (const sessionId of archive.ids) {
      if (active.has(sessionId)) continue
      const stored = storedImagesBySession.get(sessionId)
      const doc = docs.get(sessionId)
      if (stored === undefined && doc === undefined) continue
      const images = new Map()
      for (const ref of stored?.refs ?? []) images.set(ref.attachmentId, ref)
      // With a live log, the scanned retained refs are authoritative; the
      // managed index may still contain images that automatic cleanup removed.
      if (stored === undefined) {
        for (const [attachmentId, image] of Object.entries(doc?.images ?? {})) {
          images.set(attachmentId, image)
        }
      }
      if (images.size === 0) continue
      archivedTargets.push({
        id: sessionId,
        kind: 'archived',
        cwd: stored?.cwd ?? doc?.cwd,
        title: stored?.title ?? doc?.title,
        createdAt: stored?.createdAt ?? doc?.createdAt,
        images,
        managed: doc !== undefined,
        protectedLive: stored?.protectedLive,
      })
    }
    const deletedTargets = []
    for (const doc of docs.values()) {
      const sessionId = doc.sessionId
      if (active.has(sessionId) || storedIds.has(sessionId) || archive.ids.has(sessionId)) continue
      const images = new Map(Object.entries(doc.images))
      if (images.size === 0) continue
      deletedTargets.push({
        id: sessionId,
        kind: 'deleted',
        cwd: doc.cwd,
        title: doc.title,
        createdAt: doc.createdAt,
        images,
        managed: true,
      })
    }
    const sortTargets = (left, right) => targetTime(right) - targetTime(left) || left.id.localeCompare(right.id)
    archivedTargets.sort(sortTargets)
    deletedTargets.sort(sortTargets)
    return { archive, archivedTargets, deletedTargets, skippedActive }
  }

  function targetTime(target) {
    let time = typeof target.createdAt === 'number' && Number.isFinite(target.createdAt) ? target.createdAt : 0
    for (const image of target.images.values()) {
      if (typeof image.time === 'number' && Number.isFinite(image.time) && image.time > time) time = image.time
    }
    return time
  }

  function retainedLiveFor(targetIds, allTargets = []) {
    const live = emptyLive()
    for (const [id, value] of liveBySession) {
      if (!targetIds.has(id)) mergeLive(live, value)
    }
    for (const [id, value] of storedBySession) {
      if (!targetIds.has(id) && !liveBySession.has(id)) mergeLive(live, value)
    }
    // A target archived Session can also contain user/read images or text
    // previews. Those references must survive even though the Session's
    // show_image results are being purged.
    for (const [id, value] of storedImagesBySession) {
      if (targetIds.has(id) && value.protectedLive !== undefined) mergeLive(live, value.protectedLive)
    }
    // A partial cleanup must not delete an attachment that still belongs to an
    // unselected cleanup target. Deleted Sessions have no stored log, so their
    // managed index is the only proof of ownership.
    for (const target of allTargets) {
      if (targetIds.has(target.id)) continue
      for (const [attachmentId, image] of target.images) {
        live.attachments.add(attachmentId)
        if (typeof image.previewPath === 'string') {
          const name = basename(image.previewPath)
          if (/^[A-Za-z0-9._-]+$/u.test(name)) live.previews.add(name)
        }
      }
    }
    return live
  }

  function uniqueTargetImages(targets) {
    const unique = new Map()
    for (const target of targets) {
      for (const [attachmentId, image] of target.images) {
        let entry = unique.get(attachmentId)
        if (entry === undefined) {
          entry = { attachment: image.attachment, previews: new Set(), cwds: new Set() }
          unique.set(attachmentId, entry)
        }
        if (typeof image.previewPath === 'string') entry.previews.add(image.previewPath)
        if (typeof target.cwd === 'string' && target.cwd !== '') entry.cwds.add(target.cwd)
      }
    }
    return unique
  }

  function summaryFor(targets, unique, retained) {
    const ids = new Set()
    for (const target of targets) for (const id of target.images.keys()) ids.add(id)
    let bytes = 0
    for (const id of ids) {
      if (retained.attachments.has(id)) continue
      const attachment = unique.get(id)?.attachment
      if (isRecord(attachment) && typeof attachment.bytes === 'number' && Number.isFinite(attachment.bytes)) {
        bytes += attachment.bytes
      }
    }
    return { sessions: targets.length, images: ids.size, bytes }
  }

  function sessionEntry(target, unique, retained) {
    const counts = summaryFor([target], unique, retained)
    return {
      id: target.id,
      images: counts.images,
      bytes: counts.bytes,
      ...(typeof target.cwd === 'string' && target.cwd !== '' ? { cwd: target.cwd } : {}),
      ...(typeof target.title === 'string' && target.title !== '' ? { title: target.title } : {}),
      ...(typeof target.createdAt === 'number' && Number.isFinite(target.createdAt) ? { createdAt: target.createdAt } : {}),
    }
  }

  function selectionFor(options) {
    const groups = options !== null && typeof options === 'object' && Array.isArray(options.groups)
      ? new Set(options.groups.filter(group => group === 'archived' || group === 'deleted'))
      : undefined
    const ids = options !== null && typeof options === 'object' && Array.isArray(options.sessionIds)
      ? new Set(options.sessionIds.filter(id => typeof id === 'string'))
      : undefined
    return { groups, ids }
  }

  function selectTargets(archivedTargets, deletedTargets, selection) {
    return [...archivedTargets, ...deletedTargets].filter(target => (
      (selection.groups === undefined || selection.groups.has(target.kind))
      && (selection.ids === undefined || selection.ids.has(target.id))
    ))
  }

  async function ensureStoredScan(force) {
    if (force || storedReady === undefined) {
      storedReady = refreshStoredSessions()
      await storedReady
      return
    }
    await storedReady
  }

  async function storedPresenceChanged() {
    if (storedBySession.size === 0) return false
    let entries
    try {
      entries = await readdir(sessionsRoot, { recursive: true, withFileTypes: true })
    } catch (error) {
      // A missing sessions root means every stored Session disappeared; the
      // normal scan handles ENOENT and leaves the managed docs as deleted.
      return error !== null && typeof error === 'object' && error.code === 'ENOENT'
    }
    const present = new Set()
    for (const entry of entries) {
      if (!entry.isFile() || !/^session\.v\d+\.jsonl(?:\.zstd)?$/u.test(entry.name)) continue
      present.add(basename(dirname(join(entry.parentPath, entry.name))))
    }
    for (const sessionId of storedBySession.keys()) {
      if (!present.has(sessionId)) return true
    }
    return false
  }

  async function runCleanup(dryRun, options = {}) {
    await flushManagedWrites()
    const force = !dryRun || options.refresh === true
    // A stats-only read can reuse the startup scan; every destructive run and
    // an explicit refresh rescans before deciding what is safe to delete.
    await ensureStoredScan(force)
    // Cheap directory-level check catches a Session deleted after startup
    // without decompressing every stored log on every Settings mount.
    if (!force && await storedPresenceChanged()) await ensureStoredScan(true)
    if (!storedOk) throw cleanupError('CLEANUP_STORED_UNREADABLE', 'stored Session logs are unreadable')
    // Refresh ownership for open Sessions too. Their image-bearing events may
    // have been compacted since startup, and the managed index is part of what
    // protects shared attachments from this destructive run.
    if (!await backfillActiveSessions()) {
      throw cleanupError('CLEANUP_ACTIVE_UNREADABLE', 'active Session images are unreadable')
    }
    const { archive, archivedTargets, deletedTargets, skippedActive } = await collectCleanupTargets()
    const allTargets = [...archivedTargets, ...deletedTargets]
    const allTargetIds = new Set(allTargets.map(target => target.id))
    const archivedTargetIds = new Set(archivedTargets.map(target => target.id))
    const deletedTargetIds = new Set(deletedTargets.map(target => target.id))
    const archivedUnique = uniqueTargetImages(archivedTargets)
    const deletedUnique = uniqueTargetImages(deletedTargets)
    const allUnique = uniqueTargetImages(allTargets)
    // Group totals assume cleaning that group while keeping the other group.
    const archivedRetained = retainedLiveFor(archivedTargetIds, allTargets)
    const deletedRetained = retainedLiveFor(deletedTargetIds, allTargets)
    const totalRetained = retainedLiveFor(allTargetIds, allTargets)
    const archived = summaryFor(archivedTargets, archivedUnique, archivedRetained)
    const deleted = summaryFor(deletedTargets, deletedUnique, deletedRetained)
    let totalBytes = 0
    for (const id of allUnique.keys()) {
      if (totalRetained.attachments.has(id)) continue
      const attachment = allUnique.get(id)?.attachment
      if (isRecord(attachment) && typeof attachment.bytes === 'number' && Number.isFinite(attachment.bytes)) {
        totalBytes += attachment.bytes
      }
    }
    const summary = {
      generatedAt: now(),
      archived,
      deleted,
      total: { sessions: allTargets.length, images: allUnique.size, bytes: totalBytes },
      archivedSessions: archivedTargets.map(target => sessionEntry(target, archivedUnique, archivedRetained)),
      deletedSessions: deletedTargets.map(target => sessionEntry(target, deletedUnique, deletedRetained)),
      skippedActive,
      archiveRegistryAvailable: archive.available,
    }
    const selection = selectionFor(options)
    const targets = selectTargets(archivedTargets, deletedTargets, selection)
    const targetIds = new Set(targets.map(target => target.id))
    const retained = retainedLiveFor(targetIds, allTargets)
    const unique = uniqueTargetImages(targets)
    if (dryRun) return { dryRun: true, summary }
    if (targets.length === 0) {
      return {
        dryRun: false,
        summary,
        removed: { sessions: 0, images: 0, attachments: 0, bytes: 0, previews: 0, notes: 0, failed: 0 },
      }
    }

    const removed = { sessions: 0, images: unique.size, attachments: 0, bytes: 0, previews: 0, notes: 0, failed: 0 }
    const attachmentResults = new Map()
    const previewsHandled = new Set()
    for (const target of targets) {
      let failed = false
      const protectedAttachments = target.protectedLive?.attachments ?? new Set()
      const noteIds = [...target.images.keys()].filter(id => !protectedAttachments.has(id))
      try {
        await clearNotes(target.id, noteIds)
        removed.notes += 1
      } catch (error) {
        failed = true
        removed.failed += 1
        log(`manual note cleanup failed for ${target.id}`, error)
      }
      for (const [attachmentId, image] of target.images) {
        if (typeof image.previewPath === 'string') {
          const previewName = basename(image.previewPath)
          if (!retained.previews.has(previewName)) {
            const key = `${target.cwd ?? ''}\u0000${image.previewPath}`
            if (!previewsHandled.has(key)) {
              previewsHandled.add(key)
              const ok = await deletePreviewIn(target.cwd, image.previewPath, retained.previews)
              if (ok) removed.previews += 1
              else {
                failed = true
                removed.failed += 1
              }
            }
          }
        }
        if (!retained.attachments.has(attachmentId)) {
          let ok = attachmentResults.get(attachmentId)
          if (ok === undefined) {
            ok = await deleteAttachment(image.attachment)
            attachmentResults.set(attachmentId, ok)
            if (ok) {
              removed.attachments += 1
              const bytes = isRecord(image.attachment) && typeof image.attachment.bytes === 'number'
                ? image.attachment.bytes
                : 0
              removed.bytes += bytes
            } else {
              failed = true
              removed.failed += 1
            }
          } else if (!ok) {
            failed = true
          }
        }
      }
      if (!failed) {
        removed.sessions += 1
        storedBySession.delete(target.id)
        storedImagesBySession.delete(target.id)
        invalidateGlobalLive()
        if (target.kind === 'archived') await markPurged(target.id)
        if (target.managed) await removeManagedDoc(target.id).catch(() => {})
      }
    }
    return { dryRun: false, summary, removed }
  }

  async function withMaintenance(task) {
    if (maintenance) throw cleanupError('CLEANUP_BUSY', 'an image cleanup is already running')
    maintenance = true
    try {
      await ensurePurged()
      await storedReady
      await Promise.allSettled([...inFlight.values()])
      return await task()
    } finally {
      maintenance = false
      for (const session of ctx.sessions?.list?.() ?? []) schedule(session, 0)
    }
  }

  function cleanupSummary(options) {
    return withMaintenance(() => runCleanup(true, options))
  }

  function manualCleanup(options) {
    return withMaintenance(() => runCleanup(false, options))
  }

  async function backfillActiveSessions() {
    let complete = true
    for (const session of ctx.sessions?.list?.() ?? []) {
      if (!isRecord(session) || typeof session.id !== 'string') continue
      let events
      try {
        events = typeof session.snapshotEvents === 'function' ? session.snapshotEvents() : undefined
      } catch (error) {
        complete = false
        log(`active Session "${session.id}" could not be read`, error)
        continue
      }
      if (!Array.isArray(events)) {
        complete = false
        continue
      }
      // Seed the exact retained set: live images plus user/show images kept by
      // a live compaction checkpoint. Rewind-stale and compacted read images
      // are intentionally absent.
      liveBySession.set(session.id, retainedRefsFromEvents(events))
      seededSessions.add(session.id)
      invalidateGlobalLive()
      if (purgedSessions.has(session.id)) continue
      try {
        const header = events.find(event => event.type === 'session')
        const cwd = isRecord(header) && typeof header.cwd === 'string' ? header.cwd : undefined
        const createdAt = isRecord(header) && typeof header.createdAt === 'number' && Number.isFinite(header.createdAt)
          ? header.createdAt
          : undefined
        await mergeManagedRefs(session.id, cwd, showImageRefs(events), {
          title: sessionTitleFromEvents(events),
          createdAt,
        })
      } catch (error) {
        log(`active Session "${session.id}" could not be indexed`, error)
      }
    }
    return complete
  }

  async function start() {
    await ensurePurged()
    const activeComplete = await backfillActiveSessions()
    storedReady = scanStoredSessions()
    await storedReady
    // If an active Session's refs were unavailable, its shared attachments may
    // not be in retained. Do not sweep stored orphans in that state.
    if (activeComplete) await cleanStoredOrphans()
    for (const session of ctx.sessions?.list?.() ?? []) schedule(session, 0)
  }

  function dispose() {
    for (const pending of timers.values()) {
      if (pending.timer !== undefined) clearTimeout(pending.timer)
    }
    timers.clear()
  }

  return {
    start, observe, reconcile, schedule, dispose, liveBySession, storedBySession, globalLive,
    recordImage, cleanupSummary, manualCleanup,
  }
}
