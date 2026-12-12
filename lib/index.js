/**
 * Host half of `dsh-session-images`.
 *
 * `show_image` commits one PNG/JPEG/WebP/GIF file as a durable attachment and
 * records the durable reference, caption, and resolved path in the tool
 * result's presentation metadata. The model receives a short text receipt (no
 * image block), so a text-only model can still show pictures to the user; the
 * browser half renders the attachment from that metadata.
 *
 * @module dsh-session-images
 */

import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, extname, join } from 'node:path'
import { createImageJanitor } from './cleanup.js'

/** Stable marker read by the browser half from `tool/result.data.meta`. */
export const META_KIND = 'dsh-session-image'
/** Metadata schema version; bump on an incompatible shape change. */
export const META_VERSION = 1

/** Exact authenticated Fetch route shared by the browser half. */
export const NOTES_ROUTE = '/api/session-images/notes'
/** Exact authenticated Fetch route for archived/deleted image cleanup. */
export const CLEANUP_ROUTE = '/api/session-images/cleanup'
/** Maximum characters in one image note. */
export const MAX_NOTE_LENGTH = 4000
/** Maximum notes kept for one Session. */
export const MAX_NOTES_PER_SESSION = 2000
const MAX_ID_LENGTH = 200
/** Encoded-byte budget of one display-sized inline preview. */
const INLINE_PREVIEW_BYTES = 1024 * 1024

/** Supported image extensions and their declared media types. */
const IMAGE_EXTENSIONS = Object.freeze({
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
})

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
const JPEG_SIGNATURE = [0xff, 0xd8, 0xff]

function matchesBytes(data, offset, expected) {
  if (data.byteLength < offset + expected.length) return false
  return expected.every((byte, index) => data[offset + index] === byte)
}

function matchesAscii(data, offset, value) {
  if (data.byteLength < offset + value.length) return false
  for (let index = 0; index < value.length; index += 1) {
    if (data[offset + index] !== value.charCodeAt(index)) return false
  }
  return true
}

/**
 * Detect a supported image from its file signature.
 * @param {Uint8Array} data - file bytes.
 * @returns {'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif' | undefined} media type.
 */
export function sniffImageMediaType(data) {
  if (matchesBytes(data, 0, PNG_SIGNATURE)) return 'image/png'
  if (matchesBytes(data, 0, JPEG_SIGNATURE)) return 'image/jpeg'
  if (matchesAscii(data, 0, 'GIF87a') || matchesAscii(data, 0, 'GIF89a')) return 'image/gif'
  if (matchesAscii(data, 0, 'RIFF') && matchesAscii(data, 8, 'WEBP')) return 'image/webp'
  return undefined
}

/**
 * Declared media type for a path extension.
 * @param {string} filePath - model-supplied path.
 * @returns {string | undefined} media type, or undefined for a non-image or extension-less path.
 */
export function imageMediaTypeForPath(filePath) {
  return IMAGE_EXTENSIONS[extname(filePath).toLowerCase()]
}

function normalizeOptionalText(value, field, maxLength) {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw new Error(`${field} must be a string when provided`)
  const text = value.trim()
  if (text.length === 0) return undefined
  if (text.length > maxLength) throw new Error(`${field} must be at most ${maxLength} characters`)
  return text
}

function friendlyReadError(error, displayPath) {
  if (error !== null && typeof error === 'object' && error.code === 'FS_TOO_LARGE') {
    return new Error(`cannot show "${displayPath}": the file exceeds the deployment's image byte limit; downscale the image and retry`, { cause: error })
  }
  return error
}

function friendlySaveError(error, displayPath, attachments) {
  if (error === null || typeof error !== 'object' || typeof error.code !== 'string') return error
  switch (error.code) {
    case 'IMAGE_DIMENSION_TOO_LARGE':
      return new Error(`cannot show "${displayPath}": at least one image side exceeds the ${attachments.imageLimits.maxImageDimension}px limit; downscale the image and retry`, { cause: error })
    case 'IMAGE_TOO_MANY_PIXELS':
      return new Error(`cannot show "${displayPath}": the image exceeds the ${attachments.imageLimits.maxImagePixels}-pixel decoded-size limit; downscale the image and retry`, { cause: error })
    case 'IMAGE_TOO_LARGE':
      return new Error(`cannot show "${displayPath}": the image cannot be stored within the deployment's byte limits; downscale the image and retry`, { cause: error })
    case 'INVALID_IMAGE':
      return new Error(`cannot show "${displayPath}": the bytes do not decode as a supported PNG/JPEG/WebP/GIF image; the file may be truncated or corrupt`, { cause: error })
    case 'IMAGE_TYPE_MISMATCH':
      return new Error(`cannot show "${displayPath}": the file extension declares a different image format than the bytes use; rename it to match or convert it to PNG/JPEG/WebP/GIF`, { cause: error })
    case 'ATTACHMENT_WRITE_FAILED':
      if (/16-bit PNG/iu.test(String(error.message))) {
        return new Error(`cannot show "${displayPath}": the 16-bit PNG could not be normalized to 8-bit sRGB; convert it to an 8-bit PNG/JPEG/WebP and retry`, { cause: error })
      }
      return error
    default:
      return error
  }
}

/**
 * Normalize one attachment reference into a lossless-JSON value.
 * @param {object} ref - durable attachment reference from `ctx.attachments.saveImage`.
 * @returns {object} plain attachment metadata.
 */
function attachmentMeta(ref) {
  return {
    attachmentId: ref.attachmentId,
    mediaType: ref.mediaType,
    bytes: ref.bytes,
    width: ref.width,
    height: ref.height,
    ...(ref.name === undefined ? {} : { name: ref.name }),
    ...(ref.originalDimensions === undefined ? {} : {
      originalDimensions: {
        width: ref.originalDimensions.width,
        height: ref.originalDimensions.height,
      },
    }),
  }
}

/** JSON Schema for the `show_image` result. */
const IMAGE_VALUE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    path: { type: 'string' },
    attachment: {
      type: 'object',
      additionalProperties: false,
      properties: {
        attachmentId: { type: 'string' },
        mediaType: { type: 'string', enum: ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] },
        bytes: { type: 'integer' },
        width: { type: 'integer' },
        height: { type: 'integer' },
        name: { type: 'string' },
        originalDimensions: {
          type: 'object',
          additionalProperties: false,
          properties: {
            width: { type: 'integer' },
            height: { type: 'integer' },
          },
          required: ['width', 'height'],
        },
      },
      required: ['attachmentId', 'mediaType', 'bytes', 'width', 'height'],
    },
    caption: { type: 'string' },
    title: { type: 'string' },
    placement: { type: 'string', enum: ['card', 'inline'] },
    size: { type: 'string', enum: ['small', 'medium', 'large'] },
    inline: {
      type: 'object',
      additionalProperties: false,
      properties: {
        path: { type: 'string' },
        markdown: { type: 'string' },
      },
      required: ['path', 'markdown'],
    },
  },
  required: ['path', 'attachment'],
}

/** JSON Schema for `show_image` arguments. */
const PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  properties: {
    file_path: {
      type: 'string',
      description: 'PNG/JPEG/WebP/GIF file to show. Relative paths resolve against the Session working directory.',
    },
    caption: {
      type: 'string',
      description: 'Short caption shown under the image, in the user language. Describe what the image shows.',
    },
    title: {
      type: 'string',
      description: 'Optional short heading for the image card.',
    },
    placement: {
      type: 'string',
      enum: ['card', 'inline'],
      description: 'card shows an automatic image row at the tool position; inline suppresses that row and requires the returned Markdown inside your final answer.',
    },
    size: {
      type: 'string',
      enum: ['small', 'medium', 'large'],
      description: 'Inline preview size, capped by the image long edge: small 480px, medium 960px, large 1440px. Aspect ratio is preserved, so portrait screenshots stay legible.',
    },
  },
  required: ['file_path'],
}

/** Model-facing description. */
const DESCRIPTION = 'Show an image file to the user. '
  + 'Use this after taking a screenshot or producing a visual result (for example with Playwright or the OS screenshot tool), '
  + 'so the user can see the page, chart, diagram, or UI state without digging through files. '
  + 'The image becomes a durable card in the chat and an entry in the Session Images view. '
  + 'Set placement "inline" when the image should appear between paragraphs of your final answer: the tool returns a ready Markdown image and suppresses the automatic card, so you must include that Markdown at the exact point. Omit placement for a card at the tool-call position. '
  + 'The result also includes a display-sized inline preview and a ready-to-use Markdown snippet; when the image belongs in your final answer, place that snippet at the relevant point and do not paste the full-resolution original. '
  + 'You do not receive the image pixels; call read_image separately (when available) only if you need to inspect the image yourself. '
  + 'Write the caption in the user language and say what the image shows.'

/** Default on-disk root for Session image notes. */
function defaultNotesRoot() {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  return join(home, 'storages', 'session-images', 'notes')
}

/** Create one coded error the route can translate without leaking internals. */
function notesError(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}

/** Serialize mutations per key without leaking a rejected tail as unhandled. */
function createSerialQueues() {
  const tails = new Map()
  return function enqueue(key, task) {
    const previous = tails.get(key) ?? Promise.resolve()
    const run = previous.then(task, task)
    const tail = run.then(() => undefined, () => undefined)
    tails.set(key, tail)
    void tail.finally(() => {
      if (tails.get(key) === tail) tails.delete(key)
    })
    return run
  }
}

/** Write one small JSON file through a same-directory temp file and rename. */
async function writeAtomic(file, contents) {
  await mkdir(dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.${randomUUID()}.tmp`
  await writeFile(temp, contents, 'utf8')
  try {
    await rename(temp, file)
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {})
    throw error
  }
}

/**
 * Create the durable notes sidecar for Session image notes.
 *
 * Notes live outside the Session log in `$DSH_HOME/storages/session-images/notes`;
 * the Session id is hashed for the filename, and each mutation is serialized
 * per Session. The browser talks to this store through {@link NOTES_ROUTE}.
 *
 * @param {{ root?: string, now?: () => number, maxNotes?: number }} [options] - test and deployment overrides.
 * @returns {{ list: (sessionId: string) => Promise<object>, set: (sessionId: string, attachmentId: string, text: string) => Promise<{ note: object | null }>, deleteMany: (sessionId: string, attachmentIds: readonly string[]) => Promise<{ removed: number }>, root: string }} notes store.
 */
export function createNotesStore(options = {}) {
  const root = options.root ?? defaultNotesRoot()
  const now = options.now ?? Date.now
  const maxNotes = options.maxNotes ?? MAX_NOTES_PER_SESSION
  const enqueue = createSerialQueues()

  function fileFor(sessionId) {
    const digest = createHash('sha256').update(sessionId, 'utf8').digest('hex')
    return join(root, `${digest}.json`)
  }

  async function readNotes(sessionId) {
    let raw
    try {
      raw = await readFile(fileFor(sessionId), 'utf8')
    } catch (error) {
      if (error !== null && typeof error === 'object' && error.code === 'ENOENT') return Object.create(null)
      throw error
    }
    let parsed
    try {
      parsed = JSON.parse(raw)
    } catch {
      return Object.create(null)
    }
    if (parsed === null || typeof parsed !== 'object' || parsed.version !== 1
      || parsed.sessionId !== sessionId || parsed.notes === null || typeof parsed.notes !== 'object') {
      return Object.create(null)
    }
    const notes = Object.create(null)
    for (const [id, value] of Object.entries(parsed.notes)) {
      if (typeof id !== 'string' || value === null || typeof value !== 'object') continue
      const text = value.text
      if (typeof text !== 'string' || text.length === 0 || text.length > MAX_NOTE_LENGTH) continue
      const updatedAt = typeof value.updatedAt === 'number' && Number.isFinite(value.updatedAt) ? value.updatedAt : 0
      notes[id] = { text, updatedAt }
    }
    return notes
  }

  function list(sessionId) {
    return enqueue(sessionId, () => readNotes(sessionId))
  }

  function set(sessionId, attachmentId, text) {
    return enqueue(sessionId, async () => {
      const notes = await readNotes(sessionId)
      const trimmed = typeof text === 'string' ? text.trim() : ''
      if (trimmed.length > MAX_NOTE_LENGTH) throw notesError('NOTE_TOO_LONG', 'note is too long')
      if (trimmed === '') {
        delete notes[attachmentId]
      } else {
        if (!Object.hasOwn(notes, attachmentId) && Object.keys(notes).length >= maxNotes) {
          throw notesError('NOTES_TOO_MANY', 'too many notes for this session')
        }
        notes[attachmentId] = { text: trimmed, updatedAt: now() }
      }
      await writeAtomic(fileFor(sessionId), JSON.stringify({
        version: 1,
        sessionId,
        notes,
      }, null, 2))
      return { note: Object.hasOwn(notes, attachmentId) ? notes[attachmentId] : null }
    })
  }

  function deleteMany(sessionId, attachmentIds) {
    if (!Array.isArray(attachmentIds)) return Promise.resolve({ removed: 0 })
    return enqueue(sessionId, async () => {
      const notes = await readNotes(sessionId)
      let removed = 0
      for (const attachmentId of attachmentIds) {
        if (typeof attachmentId !== 'string' || !Object.hasOwn(notes, attachmentId)) continue
        delete notes[attachmentId]
        removed += 1
      }
      if (removed === 0) return { removed: 0 }
      if (Object.keys(notes).length === 0) await rm(fileFor(sessionId), { force: true })
      else await writeAtomic(fileFor(sessionId), JSON.stringify({
        version: 1,
        sessionId,
        notes,
      }, null, 2))
      return { removed }
    })
  }

  return { list, set, deleteMany, root }
}

/** Narrow one route id without allowing control characters or unbounded keys. */
function validRouteId(value) {
  return typeof value === 'string'
    && value.length > 0
    && value.length <= MAX_ID_LENGTH
    && !/[\u0000-\u001f\u007f]/u.test(value)
}

/** JSON response helper shared by every notes route outcome. */
function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  })
}

/**
 * Build the exact Fetch handler for image notes.
 * @param {ReturnType<typeof createNotesStore>} store - durable notes store.
 * @returns {(request: Request) => Promise<Response>} authenticated route handler.
 */
export function createNotesHandler(store) {
  return async function notesHandler(request) {
    try {
      if (request.method === 'GET') {
        const url = new URL(request.url)
        const sessionId = url.searchParams.get('sessionId')
        if (!validRouteId(sessionId)) return jsonResponse(400, { ok: false, error: 'invalid sessionId' })
        return jsonResponse(200, { ok: true, notes: await store.list(sessionId) })
      }
      if (request.method === 'POST') {
        let body
        try {
          body = await request.json()
        } catch {
          return jsonResponse(400, { ok: false, error: 'invalid JSON body' })
        }
        if (body === null || typeof body !== 'object' || Array.isArray(body)) {
          return jsonResponse(400, { ok: false, error: 'invalid body' })
        }
        const { sessionId, attachmentId, text } = body
        if (!validRouteId(sessionId)) return jsonResponse(400, { ok: false, error: 'invalid sessionId' })
        if (!validRouteId(attachmentId)) return jsonResponse(400, { ok: false, error: 'invalid attachmentId' })
        if (typeof text !== 'string') return jsonResponse(400, { ok: false, error: 'text must be a string' })
        if (text.length > MAX_NOTE_LENGTH) return jsonResponse(400, { ok: false, error: 'note is too long' })
        const result = await store.set(sessionId, attachmentId, text)
        return jsonResponse(200, { ok: true, note: result.note })
      }
      return jsonResponse(405, { ok: false, error: 'method not allowed' })
    } catch (error) {
      if (error !== null && typeof error === 'object' && error.code === 'NOTES_TOO_MANY') {
        return jsonResponse(413, { ok: false, error: 'too many notes for this session' })
      }
      return jsonResponse(500, { ok: false, error: 'notes unavailable' })
    }
  }
}

/**
 * Build the exact Fetch handler for manual archived/deleted image cleanup.
 * @param {() => object | undefined} getJanitor - resolves the live janitor.
 * @returns {(request: Request) => Promise<Response>} authenticated route handler.
 */
export function createCleanupHandler(getJanitor) {
  return async function cleanupHandler(request) {
    const janitor = getJanitor()
    if (janitor === undefined || janitor === null) {
      return jsonResponse(503, { ok: false, error: 'cleanup not mounted' })
    }
    try {
      if (request.method === 'GET') {
        let refresh = false
        try {
          refresh = new URL(request.url).searchParams.get('refresh') === '1'
        } catch {
          // Keep the cached summary if the request URL is not absolute.
        }
        const result = await janitor.cleanupSummary({ refresh })
        return jsonResponse(200, { ok: true, summary: result.summary })
      }
      if (request.method === 'POST') {
        let body
        try {
          body = await request.json()
        } catch {
          return jsonResponse(400, { ok: false, error: 'invalid JSON body' })
        }
        if (body === null || typeof body !== 'object' || Array.isArray(body)) {
          return jsonResponse(400, { ok: false, error: 'invalid body' })
        }
        const dryRun = body.dryRun === true
        if (!dryRun && body.confirm !== true) {
          return jsonResponse(400, { ok: false, error: 'confirmation required' })
        }
        const selection = {}
        if (body.groups !== undefined) {
          if (!Array.isArray(body.groups) || body.groups.length === 0
            || body.groups.some(group => group !== 'archived' && group !== 'deleted')) {
            return jsonResponse(400, { ok: false, error: 'invalid cleanup groups' })
          }
          selection.groups = [...new Set(body.groups)]
        }
        if (body.sessionIds !== undefined) {
          if (!Array.isArray(body.sessionIds) || body.sessionIds.length === 0
            || body.sessionIds.length > 1000
            || body.sessionIds.some(id => typeof id !== 'string' || id === '')) {
            return jsonResponse(400, { ok: false, error: 'invalid cleanup session ids' })
          }
          selection.sessionIds = [...new Set(body.sessionIds)]
        }
        const result = dryRun
          ? await janitor.cleanupSummary(selection)
          : await janitor.manualCleanup(selection)
        return jsonResponse(200, {
          ok: true,
          summary: result.summary,
          ...(result.removed === undefined ? {} : { removed: result.removed }),
        })
      }
      return jsonResponse(405, { ok: false, error: 'method not allowed' })
    } catch (error) {
      if (error !== null && typeof error === 'object' && error.code === 'CLEANUP_BUSY') {
        return jsonResponse(409, { ok: false, error: 'cleanup already running' })
      }
      if (error !== null && typeof error === 'object' && error.code === 'CLEANUP_STORED_UNREADABLE') {
        return jsonResponse(503, { ok: false, error: 'stored session logs are unreadable' })
      }
      if (error !== null && typeof error === 'object' && error.code === 'CLEANUP_ACTIVE_UNREADABLE') {
        return jsonResponse(503, { ok: false, error: 'active session images are unreadable' })
      }
      const detail = error instanceof Error ? error.message : String(error)
      return jsonResponse(500, {
        ok: false,
        error: 'cleanup failed',
        ...(detail === '' ? {} : { detail: detail.slice(0, 500) }),
      })
    }
  }
}

/**
 * Build one reusable `show_image` definition bound to a context that has
 * `fs`, `workingDirectory`, `tools`, and `attachments`.
 * @param {import('@deepseek-ai/cordis').Context} ctx - host plugin context.
 * @param {{ onShown?: (record: object) => void | Promise<void> }} [options] - optional ownership-index hook.
 * @returns {object} registry-ready tool definition.
 */
export function createShowImageTool(ctx, options = {}) {
  const onShown = options.onShown
  return {
    name: 'show_image',
    description: DESCRIPTION,
    parameters: PARAMETERS,
    isConcurrencySafe: () => true,
    presentCall(args) {
      if (args === null || typeof args !== 'object') return undefined
      const filePath = typeof args.file_path === 'string' ? args.file_path : ''
      return {
        card: 'generic',
        title: filePath === '' ? 'Show image' : `Show image ${filePath}`,
        kind: 'read',
        ...(filePath === '' ? {} : { locations: [{ path: filePath }] }),
      }
    },
    output: {
      schema: IMAGE_VALUE_SCHEMA,
      render(_args, value) {
        const caption = value.caption === undefined ? '' : ` Caption: "${value.caption}".`
        const placement = value.placement === 'inline'
          ? ' Inline placement is active: the automatic card is disabled. You MUST include the Markdown below at the exact point in your final answer where the image should appear; otherwise the user only sees it in the Images view.'
          : ' An automatic image row is shown at this tool result. If you want the image between paragraphs of your final answer, call show_image again with placement: "inline"; card mode does not return inline Markdown.'
        const inline = value.inline === undefined
          ? ''
          : `\nInline preview Markdown (paste at the desired point): ${value.inline.markdown}\nUse the preview path above, not the original full-resolution file.`
        return [{
          type: 'text',
          text: `Displayed image ${value.path} to the user (${value.attachment.width}x${value.attachment.height} px).${caption} `
            + 'The image is not part of your context; call read_image only if you need to inspect it.'
            + placement
            + inline,
        }]
      },
      presentationMeta(_args, value) {
        return {
          kind: META_KIND,
          version: META_VERSION,
          path: value.path,
          attachment: value.attachment,
          ...(value.caption === undefined ? {} : { caption: value.caption }),
          ...(value.title === undefined ? {} : { title: value.title }),
          ...(value.placement === undefined ? {} : { placement: value.placement }),
          ...(value.size === undefined ? {} : { size: value.size }),
          ...(value.inline === undefined ? {} : { previewPath: value.inline.path }),
        }
      },
    },
    async execute(args, exec) {
      if (args === null || typeof args !== 'object') throw new Error('arguments must be an object')
      if (typeof args.file_path !== 'string' || args.file_path.trim().length === 0) {
        throw new Error('file_path must be a non-empty string')
      }
      const inputPath = args.file_path.trim()
      const caption = normalizeOptionalText(args.caption, 'caption', 4000)
      const title = normalizeOptionalText(args.title, 'title', 200)
      let placement = args.placement === 'inline' ? 'inline' : 'card'
      const size = args.size === 'small' || args.size === 'large' ? args.size : 'medium'

      const extension = extname(inputPath).toLowerCase()
      const declared = imageMediaTypeForPath(inputPath)
      if (declared === undefined && extension !== '') {
        throw new Error(`cannot show "${inputPath}": the ${extension} extension does not declare a supported image format; show_image accepts PNG/JPEG/WebP/GIF files`)
      }

      const attachments = ctx.get('attachments')
      if (attachments === undefined) {
        throw new Error('cannot show an image: no attachment service is mounted')
      }
      if (declared !== undefined && !attachments.imageLimits.mediaTypes.includes(declared)) {
        throw new Error(`cannot show "${inputPath}": ${declared} images are not accepted by this deployment`)
      }

      const cwd = exec.agent === undefined
        ? undefined
        : await ctx.workingDirectory.ensure(exec.agent, exec.signal)
      const target = await ctx.fs.resolve(inputPath, {
        ...(cwd === undefined ? {} : { cwd }),
        signal: exec.signal,
      })
      const info = await ctx.fs.stat(target, exec.signal)
      if (info === undefined) {
        throw new Error(`cannot show "${target.displayPath}": not found`)
      }
      if (info.type !== 'file') {
        throw new Error(`cannot show "${target.displayPath}": not a regular file`)
      }

      // The per-message aggregate bound applies because the image rides one
      // durable reference for one card.
      const byteCap = Math.min(attachments.imageLimits.maxImageBytes, attachments.imageLimits.maxMessageImageBytes)
      let data
      try {
        data = await ctx.fs.readBytes(target, exec.signal, byteCap)
      } catch (error) {
        throw friendlyReadError(error, target.displayPath)
      }
      const mediaType = declared ?? sniffImageMediaType(data)
      if (mediaType === undefined) {
        throw new Error(`cannot show "${target.displayPath}": the file content is not a supported image format; show_image accepts PNG/JPEG/WebP/GIF`)
      }
      if (!attachments.imageLimits.mediaTypes.includes(mediaType)) {
        throw new Error(`cannot show "${target.displayPath}": ${mediaType} images are not accepted by this deployment`)
      }

      let ref
      try {
        ref = await attachments.saveImage({
          data,
          mediaType,
          name: basename(target.displayPath) || undefined,
        })
      } catch (error) {
        throw friendlySaveError(error, target.displayPath, attachments)
      }

      let resolvedPath
      try {
        resolvedPath = ctx.fs.processPath(target)
      } catch {
        resolvedPath = target.displayPath
      }

      // Optional display-sized preview for a controlled inline image in the
      // model's final answer. A preview failure never fails the durable card.
      let inline
      try {
        if (placement === 'inline' && typeof attachments.readImageRequest === 'function' && cwd !== undefined) {
          // Cap the long edge, not a fixed landscape box. A portrait phone
          // screenshot is 1280x2832; a 960x420 box used to reduce it to
          // 190x420, which then opened in DSH's native image preview at that
          // tiny intrinsic size. A long-edge cap keeps portrait previews
          // usable without upscaling small images.
          const maxEdge = size === 'small' ? 480 : size === 'large' ? 1440 : 960
          const scale = Math.min(1, maxEdge / Math.max(ref.width, ref.height))
          const projected = await attachments.readImageRequest(ref, {
            width: Math.max(1, Math.round(ref.width * scale)),
            height: Math.max(1, Math.round(ref.height * scale)),
            // The request-image target was renamed: `maxBytes` is now the hard
            // encoded-byte cap `maxImageBytes`, and `imageTargetBytes` is the
            // soft target, which must not exceed the cap.
            maxImageBytes: INLINE_PREVIEW_BYTES,
            imageTargetBytes: INLINE_PREVIEW_BYTES,
          }, exec.signal)
          const extension = projected.mediaType === 'image/png'
            ? 'png'
            : projected.mediaType === 'image/webp'
              ? 'webp'
              : 'jpg'
          const safeId = ref.attachmentId.replace(/[^A-Za-z0-9._-]/gu, '_')
          const directory = join(cwd, '.dsh-session-images', 'inline')
          // Include the preview profile in the name: a re-show with a newer
          // sizing policy must not hit a browser-cached older image, and the
          // same attachment shown at different sizes should not overwrite
          // the earlier Markdown target.
          const previewPath = join(directory, `${safeId}-${maxEdge}.${extension}`)
          await mkdir(directory, { recursive: true })
          await writeFile(previewPath, projected.data)
          const alt = (caption ?? title ?? ref.name ?? 'image')
            .replace(/[\r\n]+/gu, ' ')
            .replace(/\]/gu, '\\]')
          inline = { path: previewPath, markdown: `![${alt}](<${previewPath}>)` }
        }
      } catch {
        inline = undefined
      }

      if (placement === 'inline' && inline === undefined) {
        // Never suppress the only visible surface when the inline preview failed.
        placement = 'card'
      }

      const value = {
        path: resolvedPath,
        attachment: attachmentMeta(ref),
        ...(caption === undefined ? {} : { caption }),
        ...(title === undefined ? {} : { title }),
        placement,
        size,
        ...(inline === undefined ? {} : { inline }),
      }

      // PTC sub-calls are logged as tool/ptc-dispatch and may still be retained
      // by a live parent tool result. The janitor intentionally does not manage
      // those rows, so do not put them in the manual-cleanup ownership index.
      const ptcSubCall = typeof exec.callId === 'string' && exec.callId.includes(':ptc:')
      if (typeof onShown === 'function' && !ptcSubCall) {
        const sessionId = exec.agent?.session?.id ?? exec.agent?.id
        if (typeof sessionId === 'string' && sessionId !== '') {
          try {
            await onShown({
              sessionId,
              attachment: value.attachment,
              path: resolvedPath,
              cwd,
              ...(inline === undefined ? {} : { previewPath: inline.path }),
              time: Date.now(),
            })
          } catch {
            // The durable attachment and tool result are already committed;
            // a ledger failure must not turn a successful display into an error.
          }
        }
      }
      return value
    },
    presentResult(_args, result) {
      if (result === null || typeof result !== 'object' || result.isError !== true) return undefined
      return {
        card: 'generic',
        title: 'Show image failed',
        content: result.content,
      }
    },
  }
}

/** Required Host services. */
export const inject = ['tools', 'fs', 'workingDirectory', 'sessions']

/**
 * Mount the `show_image` tool while a durable attachment store exists.
 * @param {import('@deepseek-ai/cordis').Context} ctx - host plugin context.
 */

/** Model-facing guidance that makes inline placement a hard requirement. */
const INLINE_IMAGE_PROMPT = 'When you call show_image with placement "inline", include the returned display-sized Markdown image in your final response at the exact point where the image belongs; do not omit it. Use the preview path from the tool result, never the original full-resolution path. Inline placement suppresses the automatic card. For placement "card", the UI renders the image at the tool result; do not paste a duplicate Markdown image.'

export function apply(ctx) {
  const notesStore = createNotesStore()
  ctx.inject(['systemPrompt'], (scope) => {
    scope.effect(() => {
      let order = 0
      try {
        order = scope.systemPrompt.getSectionOrder('DELIVERABLE_FILE_REFERENCES') + 1
      } catch {
        order = 0
      }
      return scope.systemPrompt.section({
        name: 'ui:session-images-inline',
        order,
        text: INLINE_IMAGE_PROMPT,
      })
    }, 'dsh-session-images: inline image prompt')
  })
  let janitor
  let janitorStarted = false

  const resolveAttachments = (scope) => {
    // Resolve through every supported Cordis surface. The outer context is the
    // most reliable source for the route fallback; the injected scope covers
    // older Hosts and test doubles.
    try {
      const viaOuter = ctx.get('attachments')
      if (viaOuter !== undefined) return viaOuter
    } catch {
      // Try the injected scope below.
    }
    if (scope !== undefined) {
      try {
        const viaScope = typeof scope.get === 'function' ? scope.get('attachments') : undefined
        if (viaScope !== undefined) return viaScope
      } catch {
        // Try the property below.
      }
      try {
        if (scope.attachments !== undefined) return scope.attachments
      } catch {
        // No attachment service on this scope.
      }
    }
    try {
      return ctx.attachments
    } catch {
      return undefined
    }
  }

  const resolveWorkspaceRegistry = () => {
    try {
      const viaGet = ctx.get('workspaceRegistry')
      if (viaGet !== undefined) return viaGet
    } catch {
      // Fall through to the property access used by older Hosts.
    }
    try {
      return ctx.workspaceRegistry
    } catch {
      return undefined
    }
  }

  const resolveSessions = () => {
    try {
      const viaGet = ctx.get('sessions')
      if (viaGet !== undefined) return viaGet
    } catch {
      // Fall through to the property access used by older Hosts.
    }
    try {
      return ctx.sessions
    } catch {
      return undefined
    }
  }

  const createJanitor = (attachments) => createImageJanitor({
    // `sessions` is not in the plugin's required inject list; read it through
    // the service store instead of the property proxy. Without this, a Host
    // context that has not declared Sessions rejects `ctx.sessions` and the
    // cleanup route returns a generic 500 before the janitor exists.
    ctx: { attachments, sessions: resolveSessions() },
    notesStore,
    workspaceRegistry: resolveWorkspaceRegistry,
  })

  // The cleanup route must not depend on the attachments injection running
  // first. If the service was missed at activation, create the janitor on the
  // first request; manual cleanup only needs the attachment store and logs.
  const startJanitor = (instance) => {
    if (janitorStarted) return
    janitorStarted = true
    void instance.start().catch(() => {})
  }

  const ensureJanitor = () => {
    if (janitor !== undefined) return janitor
    const attachments = resolveAttachments()
    if (attachments === undefined) return undefined
    janitor = createJanitor(attachments)
    startJanitor(janitor)
    return janitor
  }

  ctx.inject(['attachments'], (scope) => {
    const attachments = resolveAttachments(scope)
    if (attachments === undefined) {
      scope.tools.register(createShowImageTool(scope))
      return
    }
    // Images follow the context lifecycle: compact preserves user uploads and
    // show_image results (but not read images), while rewind cleans every
    // shadowed image. The janitor needs the event stream to keep its retained
    // set and ownership index current.
    const activeJanitor = janitor ?? createJanitor(attachments)
    janitor = activeJanitor
    scope.tools.register(createShowImageTool(scope, {
      onShown: record => activeJanitor.recordImage(record),
    }))
    if (typeof scope.on === 'function') {
      scope.effect(
        () => scope.on('session/event', (session, event) => activeJanitor.observe(session, event)),
        'dsh-session-images: image lifecycle',
      )
    }
    scope.effect(() => {
      startJanitor(activeJanitor)
      return () => activeJanitor.dispose()
    }, 'dsh-session-images: managed image startup')
  })

  // Notes are a sidecar of the Session, not model-visible events: the browser
  // writes them through one owner-only exact route and reads them back on
  // every Images-view mount. A profile without a connection keeps the tool
  // and the view, but note editing reports the service as unavailable.
  ctx.inject(['connection'], (scope) => {
    scope.effect(() => scope.connection.fetch.register({
      path: NOTES_ROUTE,
      methods: ['GET', 'POST'],
      requestBody: 'buffered',
      fetch: createNotesHandler(notesStore),
    }))
    scope.effect(() => scope.connection.fetch.register({
      path: CLEANUP_ROUTE,
      methods: ['GET', 'POST'],
      requestBody: 'buffered',
      fetch: createCleanupHandler(() => ensureJanitor()),
    }))
  })
}
