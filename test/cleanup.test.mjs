import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { zstdCompressSync } from 'node:zlib'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  collectEventRefs, allRefsFromEvents, analyzeShadowState,
  retainedRefsFromEvents, imageEntriesFromEvents, staleImageEntriesFromEvents,
  showImageRefs, createImageJanitor, sessionTitleFromEvents,
} from '../lib/cleanup.js'

const META = (id, previewPath) => ({
  kind: 'dsh-session-image',
  version: 1,
  path: '/workspace/shot.png',
  attachment: {
    attachmentId: id,
    mediaType: 'image/png',
    bytes: 10,
    width: 100,
    height: 50,
    name: 'shot.png',
  },
  ...(previewPath === undefined ? {} : { previewPath }),
})

function event(seq, type, data, extra = {}) {
  return { seq, time: 1_000 + seq, type, data, ...extra }
}

function compactCheckpoint(seq, shadowedSeqs, compactionId = `compact-${seq}`) {
  return event(seq, 'user/message', {
    role: 'user',
    source: { kind: 'compact-checkpoint', compactionId },
    content: [{ type: 'text', text: 'compacted summary' }],
  }, {
    surfaceOp: { op: 'replace', startSeq: Math.min(...shadowedSeqs), endSeq: Math.max(...shadowedSeqs) },
    sourceEventSeqs: shadowedSeqs,
  })
}

function rewind(seq, shadowedSeqs) {
  return event(seq, 'user/message', { role: 'user', content: [] }, {
    surfaceOp: { op: 'replace', startSeq: Math.min(...shadowedSeqs), endSeq: Math.max(...shadowedSeqs) },
    sourceEventSeqs: shadowedSeqs,
  })
}

test('allRefsFromEvents collects raw references, including shadowed rows', () => {
  const liveId = 'sha256-live'
  const deadId = 'sha256-dead'
  const inboxId = 'sha256-inbox'
  const events = [
    event(1, 'turn/start', { turn: 1 }),
    event(2, 'tool/result', { turn: 1, step: 1, message: { content: [] }, meta: META(liveId) }),
    event(3, 'tool/result', { turn: 1, step: 2, message: { content: [] }, meta: META(deadId, '/w/.dsh-session-images/inline/dead.png') }),
    event(4, 'compaction/summary', { shadowedSeqs: [3], shadowedRange: { start: 3, end: 3 } }),
    event(5, 'user/message', { content: [{ type: 'text', text: '![dead](</w/.dsh-session-images/inline/dead.png>)' }] }, {
      surfaceOp: { op: 'replace', startSeq: 3, endSeq: 3 },
      sourceEventSeqs: [3],
    }),
    event(6, 'agent/inbox/spliced', {
      target: 'next-turn',
      start: 0,
      inserted: [{ role: 'user', content: [{ type: 'image', attachment: META(inboxId).attachment }] }],
    }),
  ]
  const refs = allRefsFromEvents(events)
  assert.ok(refs.attachments.has(liveId))
  assert.ok(refs.attachments.has(deadId))
  assert.ok(refs.attachments.has(inboxId))
  assert.equal(refs.previews.has('dead.png'), true)
  assert.deepEqual(showImageRefs(events).map(ref => ref.attachmentId), [liveId, deadId])
  assert.deepEqual(collectEventRefs(events[1]).attachments, new Set([liveId]))
})

test('analyzeShadowState keeps compact user/show images but not compacted read images', () => {
  const user = event(1, 'user/message', {
    role: 'user',
    source: { kind: 'user' },
    content: [{ type: 'image', attachment: META('sha256-user').attachment }],
  })
  const shown = event(2, 'tool/result', { turn: 1, step: 1, message: { content: [] }, meta: META('sha256-shown', '/w/.dsh-session-images/inline/shown.png') })
  const read = event(3, 'tool/result', {
    turn: 1,
    step: 2,
    message: { content: [{ type: 'image', attachment: META('sha256-read').attachment }] },
  })
  const checkpoint = compactCheckpoint(4, [1, 2, 3])
  const state = analyzeShadowState([user, shown, read, checkpoint])
  assert.deepEqual([...state.preserved].sort((a, b) => a - b), [1, 2, 3])
  const retained = retainedRefsFromEvents([user, shown, read, checkpoint], state)
  assert.equal(retained.attachments.has('sha256-user'), true)
  assert.equal(retained.attachments.has('sha256-shown'), true)
  assert.equal(retained.attachments.has('sha256-read'), false)
  assert.equal(retained.previews.has('shown.png'), true)
  const entries = imageEntriesFromEvents([user, shown, read, checkpoint])
  assert.deepEqual(entries.map(entry => entry.source), ['user', 'shown', 'tool'])
  const stale = staleImageEntriesFromEvents([user, shown, read, checkpoint], retained)
  assert.deepEqual(stale.map(item => item.attachment.attachmentId), ['sha256-read'])

  // A rewind of the checkpoint removes the compact exception entirely.
  const undone = analyzeShadowState([user, shown, read, checkpoint, rewind(5, [4])])
  const rewound = retainedRefsFromEvents([user, shown, read, checkpoint, rewind(5, [4])], undone)
  assert.equal(rewound.attachments.size, 0)

  // The tool-result pruner replaces a row with a smaller copy. That rewrite is
  // compaction bookkeeping, not a rewind, and the live copy keeps the image.
  const prunedShown = event(2, 'tool/result', { turn: 1, step: 1, message: { content: [] }, meta: META('sha256-pruned') })
  const pruneEvent = event(3, 'compaction/prune', { shadowedSeqs: [2], shadowedRange: { start: 2, end: 2 } })
  const pruneReplacement = event(4, 'tool/result', {
    turn: 1,
    step: 1,
    message: { content: [] },
    meta: META('sha256-pruned'),
  }, {
    surfaceOp: { op: 'replace', startSeq: 2, endSeq: 2 },
    sourceEventSeqs: [2],
  })
  const prunedState = analyzeShadowState([prunedShown, pruneEvent, pruneReplacement])
  assert.equal(prunedState.generalShadowed.size, 0)
  const prunedRetained = retainedRefsFromEvents([prunedShown, pruneEvent, pruneReplacement], prunedState)
  assert.equal(prunedRetained.attachments.has('sha256-pruned'), true)

  // Nested compaction of a checkpoint keeps the original compact exception.
  const nested = analyzeShadowState([
    user,
    compactCheckpoint(10, [1], 'n1'),
    compactCheckpoint(11, [10], 'n2'),
  ])
  assert.equal(nested.preserved.has(1), true)
})

test('janitor keeps compact user/show images and cleans compacted read images', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-session-images-cleanup-'))
  const home = join(root, 'home')
  const cwd = join(root, 'workspace')
  const objects = join(home, 'attachments', 'v1', 'objects')
  const inline = join(cwd, '.dsh-session-images', 'inline')
  const userId = 'sha256-user'
  const readId = 'sha256-read'
  const shownId = 'sha256-shown'
  const liveId = 'sha256-live'
  try {
    await mkdir(join(objects, 'sha256'), { recursive: true })
    await mkdir(inline, { recursive: true })
    for (const [name, content] of [['user', 'user'], ['read', 'read'], ['shown', 'shown'], ['live', 'live']]) {
      await writeFile(join(objects, 'sha256', name), content)
    }
    await writeFile(join(inline, 'shown.jpg'), 'shown-preview')
    await writeFile(join(inline, 'live.jpg'), 'live-preview')
    const shownPreview = join(inline, 'shown.jpg')
    const livePreview = join(inline, 'live.jpg')
    const events = [
      event(1, 'turn/start', { turn: 1 }),
      event(2, 'user/message', {
        role: 'user',
        source: { kind: 'user' },
        content: [{ type: 'image', attachment: META(userId).attachment }],
      }),
      event(3, 'tool/result', {
        turn: 1,
        step: 1,
        message: { content: [{ type: 'image', attachment: META(readId).attachment }] },
      }),
      event(4, 'tool/result', { turn: 1, step: 2, message: { content: [] }, meta: META(shownId, shownPreview) }),
      event(5, 'tool/result', { turn: 1, step: 3, message: { content: [] }, meta: META(liveId, livePreview) }),
      compactCheckpoint(6, [2, 3, 4]),
    ]
    const bySeq = new Map(events.map(item => [item.seq, item]))
    const session = {
      id: 'session-cleanup',
      header: { cwd },
      surface: { nodes: [1, 5, 6] },
      eventAt: seq => bySeq.get(seq),
      snapshotEvents: () => events,
    }
    const clearedNotes = []
    const notesStore = { deleteMany: async (sessionId, attachmentIds) => { clearedNotes.push(...attachmentIds) } }
    const ctx = {
      sessions: { list: () => [session] },
      attachments: {
        imageHostPath(ref) {
          const match = /^sha256-(user|read|shown|live)$/u.exec(ref.attachmentId)
          return match === null ? undefined : join(objects, 'sha256', match[1])
        },
      },
    }
    const janitor = createImageJanitor({ ctx, notesStore, home, now: () => 1_900_000_000_000 })
    await janitor.start()
    await janitor.reconcile(session)
    assert.equal(await readFile(join(objects, 'sha256', 'user'), 'utf8'), 'user')
    assert.equal(await readFile(join(objects, 'sha256', 'shown'), 'utf8'), 'shown')
    assert.equal(await readFile(join(objects, 'sha256', 'live'), 'utf8'), 'live')
    assert.equal(await readFile(shownPreview, 'utf8'), 'shown-preview')
    assert.equal(await readFile(livePreview, 'utf8'), 'live-preview')
    await assert.rejects(readFile(join(objects, 'sha256', 'read')))
    assert.deepEqual([...new Set(clearedNotes)], [readId])
    const retained = janitor.liveBySession.get(session.id)
    assert.ok(retained.attachments.has(userId))
    assert.ok(retained.attachments.has(shownId))
    assert.ok(retained.attachments.has(liveId))
    assert.equal(retained.attachments.has(readId), false)
    janitor.dispose()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('janitor cleans user, shown, and read images after rewind', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-session-images-rewind-'))
  const home = join(root, 'home')
  const cwd = join(root, 'workspace')
  const objects = join(home, 'attachments', 'v1', 'objects')
  const userId = 'sha256-rw-user'
  const readId = 'sha256-rw-read'
  const shownId = 'sha256-rw-shown'
  try {
    await mkdir(join(objects, 'sha256'), { recursive: true })
    for (const [name, content] of [['rw-user', 'user'], ['rw-read', 'read'], ['rw-shown', 'shown']]) {
      await writeFile(join(objects, 'sha256', name), content)
    }
    const events = [
      event(1, 'turn/start', { turn: 1 }),
      event(2, 'user/message', {
        role: 'user',
        source: { kind: 'user' },
        content: [{ type: 'image', attachment: META(userId).attachment }],
      }),
      event(3, 'tool/result', {
        turn: 1,
        step: 1,
        message: { content: [{ type: 'image', attachment: META(readId).attachment }] },
      }),
      event(4, 'tool/result', { turn: 1, step: 2, message: { content: [] }, meta: META(shownId) }),
      rewind(5, [2, 3, 4]),
    ]
    const bySeq = new Map(events.map(item => [item.seq, item]))
    const session = {
      id: 'session-rewind',
      header: { cwd },
      surface: { nodes: [1, 5] },
      eventAt: seq => bySeq.get(seq),
      snapshotEvents: () => events,
    }
    const clearedNotes = []
    const notesStore = { deleteMany: async (sessionId, attachmentIds) => { clearedNotes.push(...attachmentIds) } }
    const ctx = {
      sessions: { list: () => [session] },
      attachments: {
        imageHostPath(ref) {
          const match = /^sha256-rw-(user|read|shown)$/u.exec(ref.attachmentId)
          return match === null ? undefined : join(objects, 'sha256', `rw-${match[1]}`)
        },
      },
    }
    const janitor = createImageJanitor({ ctx, notesStore, home, now: () => 1_900_000_000_000 })
    await janitor.start()
    await janitor.reconcile(session)
    for (const name of ['rw-user', 'rw-read', 'rw-shown']) {
      await assert.rejects(readFile(join(objects, 'sha256', name)))
    }
    assert.deepEqual([...new Set(clearedNotes)].sort(), [userId, readId, shownId].sort())
    assert.equal(janitor.liveBySession.get(session.id).attachments.size, 0)
    janitor.dispose()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('janitor keeps an attachment still referenced by another stored Session', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-session-images-stored-'))
  const home = join(root, 'home')
  const cwd = join(root, 'workspace')
  const objects = join(home, 'attachments', 'v1', 'objects')
  const storedDir = join(home, 'sessions', 'ws', 'session-other')
  const id = 'sha256-shared'
  try {
    await mkdir(join(objects, 'sha256'), { recursive: true })
    await mkdir(storedDir, { recursive: true })
    await writeFile(join(objects, 'sha256', 'shared'), 'shared')
    // Real JSONL logs are concatenated Zstandard frames: a header frame and
    // one or more event frames. Archived Sessions keep this exact log.
    const header = { type: 'session', version: 4, id: 'session-other', cwd }
    const user = {
      type: 'user/message',
      seq: 2,
      time: 1,
      data: { content: [{ type: 'image', attachment: META(id).attachment }] },
    }
    await writeFile(join(storedDir, 'session.v4.jsonl.zstd'), Buffer.concat([
      zstdCompressSync(Buffer.from(JSON.stringify(header) + '\n')),
      zstdCompressSync(Buffer.from(JSON.stringify(user) + '\n')),
    ]))
    const events = [
      event(1, 'turn/start', { turn: 1 }),
      event(2, 'tool/result', { turn: 1, step: 1, message: { content: [] }, meta: META(id) }),
      event(3, 'user/message', { content: [] }, {
        surfaceOp: { op: 'replace', startSeq: 2, endSeq: 2 },
        sourceEventSeqs: [2],
      }),
    ]
    const bySeq = new Map(events.map(item => [item.seq, item]))
    const session = {
      id: 'session-cleanup',
      header: { cwd },
      surface: { nodes: [1, 3] },
      eventAt: seq => bySeq.get(seq),
      snapshotEvents: () => events,
    }
    const ctx = {
      sessions: { list: () => [session] },
      attachments: { imageHostPath: ref => ref.attachmentId === id ? join(objects, 'sha256', 'shared') : undefined },
    }
    const janitor = createImageJanitor({ ctx, notesStore: { set: async () => {} }, home, now: () => 1_900_000_000_000 })
    await janitor.start()
    assert.equal(await readFile(join(objects, 'sha256', 'shared'), 'utf8'), 'shared')
    janitor.dispose()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('stored Sessions keep show_image attachments shadowed by compaction', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-session-images-orphan-'))
  const home = join(root, 'home')
  const cwd = join(root, 'workspace')
  const objects = join(home, 'attachments', 'v1', 'objects')
  const inline = join(cwd, '.dsh-session-images', 'inline')
  const storedDir = join(home, 'sessions', 'ws', 'session-old')
  const id = 'sha256-orphan'
  try {
    await mkdir(join(objects, 'sha256'), { recursive: true })
    await mkdir(inline, { recursive: true })
    await mkdir(storedDir, { recursive: true })
    await writeFile(join(objects, 'sha256', 'orphan'), 'orphan')
    await writeFile(join(inline, 'orphan.jpg'), 'orphan-preview')
    const preview = join(inline, 'orphan.jpg')
    const rows = [
      { type: 'session', version: 4, id: 'session-old', cwd },
      event(2, 'tool/result', { turn: 1, step: 1, message: { content: [] }, meta: META(id, preview) }),
      compactCheckpoint(3, [2]),
    ]
    await writeFile(join(storedDir, 'session.v4.jsonl.zstd'), zstdCompressSync(Buffer.from(rows.map(row => JSON.stringify(row)).join('\n') + '\n')))
    const clearedNotes = []
    const janitor = createImageJanitor({
      ctx: {
        sessions: { list: () => [] },
        attachments: { imageHostPath: () => join(objects, 'sha256', 'orphan') },
      },
      notesStore: { deleteMany: async (sessionId, attachmentIds) => { clearedNotes.push(...attachmentIds) } },
      home,
      now: () => 1_900_000_000_000,
    })
    await janitor.start()
    assert.equal(await readFile(join(objects, 'sha256', 'orphan'), 'utf8'), 'orphan')
    assert.equal(await readFile(preview, 'utf8'), 'orphan-preview')
    assert.deepEqual(clearedNotes, [])
    assert.equal(janitor.globalLive().attachments.has(id), true)
    janitor.dispose()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('startup cleans show_image attachments shadowed by rewind in stored Sessions', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-session-images-stored-rewind-'))
  const home = join(root, 'home')
  const cwd = join(root, 'workspace')
  const objects = join(home, 'attachments', 'v1', 'objects')
  const inline = join(cwd, '.dsh-session-images', 'inline')
  const storedDir = join(home, 'sessions', 'ws', 'session-rewound')
  const id = 'sha256-stored-rewind'
  const preview = join(inline, 'stored-rewind.jpg')
  try {
    await mkdir(join(objects, 'sha256'), { recursive: true })
    await mkdir(inline, { recursive: true })
    await mkdir(storedDir, { recursive: true })
    await writeFile(join(objects, 'sha256', 'stored-rewind'), 'stored-rewind')
    await writeFile(preview, 'stored-rewind-preview')
    const rows = [
      { type: 'session', version: 4, id: 'session-rewound', cwd },
      event(2, 'tool/result', { turn: 1, step: 1, message: { content: [] }, meta: META(id, preview) }),
      rewind(3, [2]),
    ]
    await writeFile(join(storedDir, 'session.v4.jsonl.zstd'), zstdCompressSync(Buffer.from(rows.map(row => JSON.stringify(row)).join('\n') + '\n')))
    const clearedNotes = []
    const janitor = createImageJanitor({
      ctx: {
        sessions: { list: () => [] },
        attachments: { imageHostPath: () => join(objects, 'sha256', 'stored-rewind') },
      },
      notesStore: { deleteMany: async (sessionId, attachmentIds) => { clearedNotes.push(...attachmentIds) } },
      home,
      now: () => 1_900_000_000_000,
    })
    await janitor.start()
    await assert.rejects(readFile(join(objects, 'sha256', 'stored-rewind')))
    await assert.rejects(readFile(preview))
    assert.deepEqual(clearedNotes, [id])
    assert.equal(janitor.globalLive().attachments.has(id), false)
    janitor.dispose()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

function archivedSessionLog(cwd, sessionId, refs) {
  const rows = [
    { type: 'session', version: 4, id: sessionId, cwd },
    ...refs.map((ref, index) => event(2 + index, 'tool/result', {
      turn: 1,
      step: 1,
      message: { role: 'tool', toolCallId: `call-${index}`, content: [] },
      meta: ref,
    })),
  ]
  return Buffer.from(rows.map(row => JSON.stringify(row)).join('\n') + '\n')
}

test('manual cleanup removes archived-Session images and keeps shared attachments', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-session-images-manual-'))
  const home = join(root, 'home')
  const cwd = join(root, 'workspace')
  const objects = join(home, 'attachments', 'v1', 'objects')
  const inline = join(cwd, '.dsh-session-images', 'inline')
  const archivedId = 'sha256-archived'
  const sharedId = 'sha256-shared'
  const archivedPreview = join(inline, 'archived.jpg')
  const sharedPreview = join(inline, 'shared.jpg')
  const cleared = []
  try {
    await mkdir(join(objects, 'sha256'), { recursive: true })
    await mkdir(inline, { recursive: true })
    await mkdir(join(home, 'sessions', 'ws', 'session-archived'), { recursive: true })
    await writeFile(join(objects, 'sha256', 'archived'), 'archived')
    await writeFile(join(objects, 'sha256', 'shared'), 'shared')
    await writeFile(archivedPreview, 'archived-preview')
    await writeFile(sharedPreview, 'shared-preview')
    const archivedMeta = META(archivedId, archivedPreview)
    const sharedMeta = META(sharedId, sharedPreview)
    await writeFile(join(home, 'sessions', 'ws', 'session-archived', 'session.v4.jsonl.zstd'), zstdCompressSync(archivedSessionLog(cwd, 'session-archived', [archivedMeta, sharedMeta])))
    await mkdir(join(home, 'sessions', 'ws', 'session-retained'), { recursive: true })
    const retainedMeta = META(sharedId, sharedPreview)
    await writeFile(join(home, 'sessions', 'ws', 'session-retained', 'session.v4.jsonl.zstd'), zstdCompressSync(Buffer.from([
      { type: 'session', version: 4, id: 'session-retained', cwd },
      event(2, 'tool/result', { turn: 1, step: 1, message: { content: [] }, meta: retainedMeta }),
    ].map(row => JSON.stringify(row)).join('\n') + '\n')))
    const janitor = createImageJanitor({
      ctx: {
        sessions: { list: () => [] },
        attachments: {
          imageHostPath(ref) {
            if (ref.attachmentId === archivedId) return join(objects, 'sha256', 'archived')
            if (ref.attachmentId === sharedId) return join(objects, 'sha256', 'shared')
            return undefined
          },
        },
      },
      notesStore: {
        set: async (sessionId, attachmentId, text) => {
          if (text === '') cleared.push(attachmentId)
        },
      },
      workspaceRegistry: () => ({ archivedSessionIds: ['session-archived'] }),
      home,
      now: () => 1_900_000_000_000,
    })
    await janitor.start()
    const preview = await janitor.cleanupSummary()
    assert.equal(preview.summary.archived.images, 2)
    assert.equal(preview.summary.archived.sessions, 1)
    assert.equal(preview.summary.total.images, 2)
    assert.ok(preview.summary.archived.bytes > 0)
    const result = await janitor.manualCleanup()
    assert.equal(result.removed.sessions, 1)
    assert.equal(result.removed.attachments, 1)
    assert.equal(result.removed.previews, 1)
    await assert.rejects(readFile(join(objects, 'sha256', 'archived')))
    assert.equal(await readFile(join(objects, 'sha256', 'shared'), 'utf8'), 'shared')
    await assert.rejects(readFile(archivedPreview))
    assert.equal(await readFile(sharedPreview, 'utf8'), 'shared-preview')
    assert.deepEqual(cleared.sort(), [archivedId, sharedId].sort())
    const after = await janitor.cleanupSummary()
    assert.equal(after.summary.archived.images, 0)
    assert.equal(after.summary.total.images, 0)
    janitor.dispose()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('manual cleanup keeps an attachment preserved by another Session compaction', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-session-images-shadow-shared-'))
  const home = join(root, 'home')
  const cwd = join(root, 'workspace')
  const objects = join(home, 'attachments', 'v1', 'objects')
  const sharedId = 'sha256-shadow-shared'
  const shared = join(objects, 'sha256', 'shadow-shared')
  try {
    await mkdir(join(objects, 'sha256'), { recursive: true })
    await writeFile(shared, 'shared')
    await mkdir(join(home, 'sessions', 'ws', 'session-archived'), { recursive: true })
    await writeFile(
      join(home, 'sessions', 'ws', 'session-archived', 'session.v4.jsonl.zstd'),
      zstdCompressSync(archivedSessionLog(cwd, 'session-archived', [META(sharedId)])),
    )
    await mkdir(join(home, 'sessions', 'ws', 'session-retained'), { recursive: true })
    const retainedRows = [
      { type: 'session', version: 4, id: 'session-retained', cwd },
      event(2, 'tool/result', { turn: 1, step: 1, message: { content: [] }, meta: META(sharedId) }),
      compactCheckpoint(3, [2]),
    ]
    await writeFile(
      join(home, 'sessions', 'ws', 'session-retained', 'session.v4.jsonl.zstd'),
      zstdCompressSync(Buffer.from(retainedRows.map(row => JSON.stringify(row)).join('\n') + '\n')),
    )
    const janitor = createImageJanitor({
      ctx: {
        sessions: { list: () => [] },
        attachments: { imageHostPath: () => shared },
      },
      notesStore: { set: async () => {} },
      workspaceRegistry: () => ({ archivedSessionIds: ['session-archived'] }),
      home,
      now: () => 1_900_000_000_000,
    })
    await janitor.start()
    const result = await janitor.manualCleanup({ groups: ['archived'] })
    assert.equal(result.removed.sessions, 1)
    assert.equal(result.removed.attachments, 0)
    assert.equal(await readFile(shared, 'utf8'), 'shared')
    janitor.dispose()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('manual cleanup does not keep an attachment only referenced by another Session rewind', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-session-images-rewind-shared-'))
  const home = join(root, 'home')
  const cwd = join(root, 'workspace')
  const objects = join(home, 'attachments', 'v1', 'objects')
  const sharedId = 'sha256-rewind-shared'
  const shared = join(objects, 'sha256', 'rewind-shared')
  try {
    await mkdir(join(objects, 'sha256'), { recursive: true })
    await writeFile(shared, 'shared')
    await mkdir(join(home, 'sessions', 'ws', 'session-archived'), { recursive: true })
    await writeFile(
      join(home, 'sessions', 'ws', 'session-archived', 'session.v4.jsonl.zstd'),
      zstdCompressSync(archivedSessionLog(cwd, 'session-archived', [META(sharedId)])),
    )
    await mkdir(join(home, 'sessions', 'ws', 'session-retained'), { recursive: true })
    const retainedRows = [
      { type: 'session', version: 4, id: 'session-retained', cwd },
      event(2, 'tool/result', { turn: 1, step: 1, message: { content: [] }, meta: META(sharedId) }),
      rewind(3, [2]),
    ]
    await writeFile(
      join(home, 'sessions', 'ws', 'session-retained', 'session.v4.jsonl.zstd'),
      zstdCompressSync(Buffer.from(retainedRows.map(row => JSON.stringify(row)).join('\n') + '\n')),
    )
    const janitor = createImageJanitor({
      ctx: {
        sessions: { list: () => [] },
        attachments: { imageHostPath: () => shared },
      },
      notesStore: { set: async () => {} },
      workspaceRegistry: () => ({ archivedSessionIds: ['session-archived'] }),
      home,
      now: () => 1_900_000_000_000,
    })
    await janitor.start()
    const result = await janitor.manualCleanup({ groups: ['archived'] })
    assert.equal(result.removed.sessions, 1)
    assert.equal(result.removed.attachments, 1)
    await assert.rejects(readFile(shared))
    janitor.dispose()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('manual cleanup uses the managed index for deleted Sessions', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-session-images-managed-'))
  const home = join(root, 'home')
  const cwd = join(root, 'workspace')
  const objects = join(home, 'attachments', 'v1', 'objects')
  const id = 'sha256-deleted'
  const cleared = []
  try {
    await mkdir(join(objects, 'sha256'), { recursive: true })
    await writeFile(join(objects, 'sha256', 'deleted'), 'deleted')
    const janitor = createImageJanitor({
      ctx: {
        sessions: { list: () => [] },
        attachments: { imageHostPath: ref => ref.attachmentId === id ? join(objects, 'sha256', 'deleted') : undefined },
      },
      notesStore: {
        set: async (sessionId, attachmentId, text) => {
          if (text === '') cleared.push(attachmentId)
        },
      },
      workspaceRegistry: () => ({ archivedSessionIds: [] }),
      home,
      now: () => 1_900_000_000_000,
    })
    await janitor.recordImage({
      sessionId: 'session-deleted',
      attachment: META(id).attachment,
      cwd,
      path: '/workspace/deleted.png',
      time: 1,
    })
    await janitor.start()
    const preview = await janitor.cleanupSummary()
    assert.equal(preview.summary.deleted.sessions, 1)
    assert.equal(preview.summary.deleted.images, 1)
    assert.equal(preview.summary.archived.images, 0)
    const result = await janitor.manualCleanup()
    assert.equal(result.removed.attachments, 1)
    await assert.rejects(readFile(join(objects, 'sha256', 'deleted')))
    assert.deepEqual(cleared, [id])
    const managed = await import('node:fs/promises').then(fs => fs.readdir(join(home, 'storages', 'session-images', 'managed')))
    assert.deepEqual(managed, [])
    janitor.dispose()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('manual cleanup skips archived Sessions that are still open', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-session-images-active-archive-'))
  const home = join(root, 'home')
  const cwd = join(root, 'workspace')
  const objects = join(home, 'attachments', 'v1', 'objects')
  const id = 'sha256-active-archived'
  try {
    await mkdir(join(objects, 'sha256'), { recursive: true })
    await mkdir(join(home, 'sessions', 'ws', 'session-active'), { recursive: true })
    await writeFile(join(objects, 'sha256', 'active'), 'active')
    await writeFile(join(home, 'sessions', 'ws', 'session-active', 'session.v4.jsonl.zstd'), zstdCompressSync(archivedSessionLog(cwd, 'session-active', [META(id)])))
    const janitor = createImageJanitor({
      ctx: {
        sessions: { list: () => [{ id: 'session-active', snapshotEvents: () => [] }] },
        attachments: { imageHostPath: () => join(objects, 'sha256', 'active') },
      },
      notesStore: { set: async () => {} },
      workspaceRegistry: () => ({ archivedSessionIds: ['session-active'] }),
      home,
      now: () => 1_900_000_000_000,
    })
    await janitor.start()
    const preview = await janitor.cleanupSummary()
    assert.equal(preview.summary.archived.images, 0)
    assert.equal(preview.summary.skippedActive, 1)
    const result = await janitor.manualCleanup()
    assert.equal(result.removed.attachments, 0)
    assert.equal(await readFile(join(objects, 'sha256', 'active'), 'utf8'), 'active')
    janitor.dispose()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('purged archived Sessions still protect their non-show_image attachments', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-session-images-purged-user-'))
  const home = join(root, 'home')
  const cwd = join(root, 'workspace')
  const objects = join(home, 'attachments', 'v1', 'objects')
  const shownId = 'sha256-shown'
  const userId = 'sha256-user'
  try {
    await mkdir(join(objects, 'sha256'), { recursive: true })
    await mkdir(join(home, 'sessions', 'ws', 'session-archived'), { recursive: true })
    await writeFile(join(objects, 'sha256', 'shown'), 'shown')
    await writeFile(join(objects, 'sha256', 'user'), 'user')
    const rows = [
      { type: 'session', version: 4, id: 'session-archived', cwd },
      event(2, 'user/message', {
        role: 'user',
        source: { kind: 'user' },
        content: [{ type: 'image', attachment: META(userId).attachment }],
      }),
      event(3, 'tool/result', {
        turn: 1,
        step: 1,
        message: { role: 'tool', toolCallId: 'call-shown', content: [] },
        meta: META(shownId),
      }),
    ]
    await writeFile(join(home, 'sessions', 'ws', 'session-archived', 'session.v4.jsonl.zstd'), zstdCompressSync(Buffer.from(rows.map(row => JSON.stringify(row)).join('\n') + '\n')))
    const attachments = {
      imageHostPath(ref) {
        if (ref.attachmentId === shownId) return join(objects, 'sha256', 'shown')
        if (ref.attachmentId === userId) return join(objects, 'sha256', 'user')
        return undefined
      },
    }
    const notesStore = { set: async () => {} }
    const workspaceRegistry = () => ({ archivedSessionIds: ['session-archived'] })
    const janitor = createImageJanitor({
      ctx: { sessions: { list: () => [] }, attachments },
      notesStore,
      workspaceRegistry,
      home,
      now: () => 1_900_000_000_000,
    })
    await janitor.start()
    await janitor.manualCleanup()
    await assert.rejects(readFile(join(objects, 'sha256', 'shown')))
    assert.equal(await readFile(join(objects, 'sha256', 'user'), 'utf8'), 'user')
    janitor.dispose()

    // A fresh process must reload the purge marker and still retain the user
    // attachment while excluding the show_image result that was cleaned up.
    const restarted = createImageJanitor({
      ctx: { sessions: { list: () => [] }, attachments },
      notesStore,
      workspaceRegistry,
      home,
      now: () => 1_900_000_000_000,
    })
    await restarted.start()
    assert.equal(restarted.globalLive().attachments.has(userId), true)
    assert.equal(restarted.globalLive().attachments.has(shownId), false)
    restarted.dispose()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a stored Session is backfilled so its images can be cleaned after log deletion', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-session-images-backfill-'))
  const home = join(root, 'home')
  const cwd = join(root, 'workspace')
  const objects = join(home, 'attachments', 'v1', 'objects')
  const sessionDir = join(home, 'sessions', 'ws', 'session-old')
  const id = 'sha256-backfill'
  try {
    await mkdir(join(objects, 'sha256'), { recursive: true })
    await mkdir(sessionDir, { recursive: true })
    await writeFile(join(objects, 'sha256', 'backfill'), 'backfill')
    const logPath = join(sessionDir, 'session.v4.jsonl.zstd')
    await writeFile(logPath, zstdCompressSync(archivedSessionLog(cwd, 'session-old', [META(id)])))
    const janitor = createImageJanitor({
      ctx: {
        sessions: { list: () => [] },
        attachments: { imageHostPath: () => join(objects, 'sha256', 'backfill') },
      },
      notesStore: { set: async () => {} },
      workspaceRegistry: () => ({ archivedSessionIds: [] }),
      home,
      now: () => 1_900_000_000_000,
    })
    await janitor.start()
    const managed = join(home, 'storages', 'session-images', 'managed')
    assert.equal((await import('node:fs/promises').then(fs => fs.readdir(managed))).length, 1)
    await rm(logPath)
    const preview = await janitor.cleanupSummary()
    assert.equal(preview.summary.deleted.images, 1)
    const result = await janitor.manualCleanup()
    assert.equal(result.removed.attachments, 1)
    await assert.rejects(readFile(join(objects, 'sha256', 'backfill')))
    janitor.dispose()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('manual cleanup keeps a target image also used by a non-show image event', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-session-images-target-user-'))
  const home = join(root, 'home')
  const cwd = join(root, 'workspace')
  const objects = join(home, 'attachments', 'v1', 'objects')
  const id = 'sha256-both'
  const notesCleared = []
  try {
    await mkdir(join(objects, 'sha256'), { recursive: true })
    await mkdir(join(home, 'sessions', 'ws', 'session-archived'), { recursive: true })
    await writeFile(join(objects, 'sha256', 'both'), 'both')
    const rows = [
      { type: 'session', version: 4, id: 'session-archived', cwd },
      event(2, 'user/message', {
        role: 'user',
        source: { kind: 'user' },
        content: [{ type: 'image', attachment: META(id).attachment }],
      }),
      event(3, 'tool/result', {
        turn: 1,
        step: 1,
        message: { role: 'tool', toolCallId: 'call-show', content: [] },
        meta: META(id),
      }),
    ]
    await writeFile(join(home, 'sessions', 'ws', 'session-archived', 'session.v4.jsonl.zstd'), zstdCompressSync(Buffer.from(rows.map(row => JSON.stringify(row)).join('\n') + '\n')))
    const janitor = createImageJanitor({
      ctx: {
        sessions: { list: () => [] },
        attachments: { imageHostPath: () => join(objects, 'sha256', 'both') },
      },
      notesStore: { set: async (sessionId, attachmentId, text) => { if (text === '') notesCleared.push(attachmentId) } },
      workspaceRegistry: () => ({ archivedSessionIds: ['session-archived'] }),
      home,
      now: () => 1_900_000_000_000,
    })
    await janitor.start()
    const summary = await janitor.cleanupSummary()
    assert.equal(summary.summary.archived.bytes, 0)
    const result = await janitor.manualCleanup()
    assert.equal(result.removed.attachments, 0)
    assert.equal(await readFile(join(objects, 'sha256', 'both'), 'utf8'), 'both')
    assert.deepEqual(notesCleared, [])
    janitor.dispose()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('sessionTitleFromEvents uses the first user prompt as a Session label', () => {
  const events = [
    event(1, 'agent/inbox/spliced', {
      inserted: [{ role: 'user', content: [{ type: 'text', text: '  解释一下  同态加密\n在推理中的应用。 ' }] }],
    }),
    event(2, 'user/message', { content: [{ type: 'text', text: 'later prompt' }] }),
  ]
  assert.equal(sessionTitleFromEvents(events), '解释一下 同态加密 在推理中的应用。')
  assert.equal(sessionTitleFromEvents([]), undefined)
  assert.equal(sessionTitleFromEvents([event(1, 'user/message', { content: [] })]), undefined)
})

test('manual cleanup separates archived and deleted Sessions', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-session-images-groups-'))
  const home = join(root, 'home')
  const cwd = join(root, 'workspace')
  const objects = join(home, 'attachments', 'v1', 'objects')
  const fileFor = id => join(objects, 'sha256', id)
  try {
    await mkdir(join(objects, 'sha256'), { recursive: true })
    for (const id of ['a1', 'a2', 'd1']) await writeFile(fileFor(id), id)
    for (const [sessionId, id] of [['session-a1', 'a1'], ['session-a2', 'a2']]) {
      await mkdir(join(home, 'sessions', 'ws', sessionId), { recursive: true })
      await writeFile(
        join(home, 'sessions', 'ws', sessionId, 'session.v4.jsonl.zstd'),
        zstdCompressSync(archivedSessionLog(cwd, sessionId, [META(id)])),
      )
    }
    const janitor = createImageJanitor({
      ctx: {
        sessions: { list: () => [] },
        attachments: {
          imageHostPath(ref) {
            const id = ref.attachmentId.replace(/^sha256-/u, '')
            return ['a1', 'a2', 'd1'].includes(id) ? fileFor(id) : undefined
          },
        },
      },
      notesStore: { set: async () => {} },
      workspaceRegistry: () => ({ archivedSessionIds: ['session-a1', 'session-a2'] }),
      home,
      now: () => 1_900_000_000_000,
    })
    await janitor.recordImage({
      sessionId: 'session-d1',
      attachment: META('d1').attachment,
      cwd,
      time: 1,
    })
    await janitor.start()
    const preview = await janitor.cleanupSummary()
    assert.equal(preview.summary.archived.sessions, 2)
    assert.equal(preview.summary.deleted.sessions, 1)
    assert.deepEqual(preview.summary.archivedSessions.map(item => item.id).sort(), ['session-a1', 'session-a2'])
    assert.deepEqual(preview.summary.deletedSessions.map(item => item.id), ['session-d1'])
    assert.deepEqual(preview.summary.archivedSessions.map(item => item.cwd), [cwd, cwd])

    const archivedOnly = await janitor.manualCleanup({ groups: ['archived'] })
    assert.equal(archivedOnly.removed.sessions, 2)
    assert.equal(archivedOnly.removed.images, 2)
    await assert.rejects(readFile(fileFor('a1')))
    await assert.rejects(readFile(fileFor('a2')))
    assert.equal(await readFile(fileFor('d1'), 'utf8'), 'd1')
    const afterArchived = await janitor.cleanupSummary()
    assert.equal(afterArchived.summary.archived.sessions, 0)
    assert.equal(afterArchived.summary.deleted.sessions, 1)

    const deletedOnly = await janitor.manualCleanup({ groups: ['deleted'] })
    assert.equal(deletedOnly.removed.sessions, 1)
    assert.equal(deletedOnly.removed.images, 1)
    await assert.rejects(readFile(fileFor('d1')))
    const afterAll = await janitor.cleanupSummary()
    assert.equal(afterAll.summary.total.sessions, 0)
    assert.equal(afterAll.summary.total.images, 0)
    janitor.dispose()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('manual cleanup can target a specific Session across groups', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-session-images-selected-'))
  const home = join(root, 'home')
  const cwd = join(root, 'workspace')
  const objects = join(home, 'attachments', 'v1', 'objects')
  const fileFor = id => join(objects, 'sha256', id)
  try {
    await mkdir(join(objects, 'sha256'), { recursive: true })
    for (const id of ['a1', 'a2', 'd1']) await writeFile(fileFor(id), id)
    for (const [sessionId, id] of [['session-a1', 'a1'], ['session-a2', 'a2']]) {
      await mkdir(join(home, 'sessions', 'ws', sessionId), { recursive: true })
      await writeFile(
        join(home, 'sessions', 'ws', sessionId, 'session.v4.jsonl.zstd'),
        zstdCompressSync(archivedSessionLog(cwd, sessionId, [META(id)])),
      )
    }
    const janitor = createImageJanitor({
      ctx: {
        sessions: { list: () => [] },
        attachments: {
          imageHostPath(ref) {
            const id = ref.attachmentId.replace(/^sha256-/u, '')
            return ['a1', 'a2', 'd1'].includes(id) ? fileFor(id) : undefined
          },
        },
      },
      notesStore: { set: async () => {} },
      workspaceRegistry: () => ({ archivedSessionIds: ['session-a1', 'session-a2'] }),
      home,
      now: () => 1_900_000_000_000,
    })
    await janitor.recordImage({
      sessionId: 'session-d1',
      attachment: META('d1').attachment,
      cwd,
      time: 1,
    })
    await janitor.start()
    const result = await janitor.manualCleanup({ sessionIds: ['session-a2', 'session-d1'] })
    assert.equal(result.removed.sessions, 2)
    assert.equal(result.removed.images, 2)
    assert.equal(await readFile(fileFor('a1'), 'utf8'), 'a1')
    await assert.rejects(readFile(fileFor('a2')))
    await assert.rejects(readFile(fileFor('d1')))
    const summary = await janitor.cleanupSummary()
    assert.deepEqual(summary.summary.archivedSessions.map(item => item.id), ['session-a1'])
    assert.equal(summary.summary.deleted.sessions, 0)
    janitor.dispose()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('partial cleanup preserves attachments owned by an unselected target Session', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-session-images-shared-target-'))
  const home = join(root, 'home')
  const cwd = join(root, 'workspace')
  const objects = join(home, 'attachments', 'v1', 'objects')
  const shared = join(objects, 'sha256', 'shared')
  try {
    await mkdir(join(objects, 'sha256'), { recursive: true })
    await mkdir(join(home, 'sessions', 'ws', 'session-a'), { recursive: true })
    await writeFile(shared, 'shared')
    await writeFile(
      join(home, 'sessions', 'ws', 'session-a', 'session.v4.jsonl.zstd'),
      zstdCompressSync(archivedSessionLog(cwd, 'session-a', [META('shared')])),
    )
    const janitor = createImageJanitor({
      ctx: {
        sessions: { list: () => [] },
        attachments: { imageHostPath: () => shared },
      },
      notesStore: { set: async () => {} },
      workspaceRegistry: () => ({ archivedSessionIds: ['session-a'] }),
      home,
      now: () => 1_900_000_000_000,
    })
    await janitor.recordImage({
      sessionId: 'session-deleted',
      attachment: META('shared').attachment,
      cwd,
      time: 1,
    })
    await janitor.start()
    const archivedResult = await janitor.manualCleanup({ groups: ['archived'] })
    assert.equal(archivedResult.removed.sessions, 1)
    assert.equal(archivedResult.removed.attachments, 0)
    assert.equal(await readFile(shared, 'utf8'), 'shared')
    const afterArchived = await janitor.cleanupSummary()
    assert.equal(afterArchived.summary.deleted.sessions, 1)
    const deletedResult = await janitor.manualCleanup({ groups: ['deleted'] })
    assert.equal(deletedResult.removed.attachments, 1)
    await assert.rejects(readFile(shared))
    janitor.dispose()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('cleanup summary reuses the startup scan until an explicit refresh', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-session-images-summary-cache-'))
  const home = join(root, 'home')
  const cwd = join(root, 'workspace')
  const sessionDir = join(home, 'sessions', 'ws', 'session-archived')
  const logPath = join(sessionDir, 'session.v4.jsonl.zstd')
  try {
    await mkdir(join(home, 'attachments', 'v1', 'objects'), { recursive: true })
    await mkdir(sessionDir, { recursive: true })
    await writeFile(logPath, zstdCompressSync(archivedSessionLog(cwd, 'session-archived', [META('sha256-cached')])))
    const janitor = createImageJanitor({
      ctx: {
        sessions: { list: () => [] },
        attachments: { imageHostPath: () => undefined },
      },
      notesStore: { set: async () => {} },
      workspaceRegistry: () => ({ archivedSessionIds: ['session-archived'] }),
      home,
      now: () => 1_900_000_000_000,
    })
    await janitor.start()
    await writeFile(logPath, Buffer.from('not a zstd frame'))
    const cached = await janitor.cleanupSummary()
    assert.equal(cached.summary.archived.images, 1)
    await assert.rejects(
      janitor.cleanupSummary({ refresh: true }),
      error => error.code === 'CLEANUP_STORED_UNREADABLE',
    )
    janitor.dispose()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('the persisted scan cache avoids re-reading an unchanged log', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-session-images-scan-cache-'))
  const home = join(root, 'home')
  const cwd = join(root, 'workspace')
  const sessionDir = join(home, 'sessions', 'ws', 'session-cached')
  const logPath = join(sessionDir, 'session.v4.jsonl.zstd')
  const cachePath = join(home, 'storages', 'session-images', 'scan-cache.json')
  try {
    await mkdir(join(home, 'attachments', 'v1', 'objects'), { recursive: true })
    await mkdir(sessionDir, { recursive: true })
    await writeFile(logPath, zstdCompressSync(archivedSessionLog(cwd, 'session-cached', [META('sha256-scan-cache')])))
    const janitor = createImageJanitor({
      ctx: {
        sessions: { list: () => [] },
        attachments: { imageHostPath: () => undefined },
      },
      notesStore: { set: async () => {} },
      workspaceRegistry: () => ({ archivedSessionIds: ['session-cached'] }),
      home,
      now: () => 1_900_000_000_000,
    })
    await janitor.start()
    const before = await stat(logPath)
    await writeFile(logPath, Buffer.alloc(before.size, 0))
    const after = await stat(logPath)
    // Keep the cache key valid after changing the bytes; this exercises cache
    // reuse without relying on filesystem timestamp precision.
    const cache = JSON.parse(await readFile(cachePath, 'utf8'))
    cache.sessions['session-cached'].size = after.size
    cache.sessions['session-cached'].mtimeMs = after.mtimeMs
    await writeFile(cachePath, JSON.stringify(cache), 'utf8')
    const cached = await janitor.cleanupSummary({ refresh: true })
    assert.equal(cached.summary.archived.images, 1)
    await rm(cachePath)
    await assert.rejects(
      janitor.cleanupSummary({ refresh: true }),
      error => error.code === 'CLEANUP_STORED_UNREADABLE',
    )
    janitor.dispose()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
