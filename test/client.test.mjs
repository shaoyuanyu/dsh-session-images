import assert from 'node:assert/strict'
import { test } from 'node:test'

let loaded
globalThis.window = {
  __ModuleLoader__: {
    load(spec) {
      loaded = spec
    },
  },
}

await import('../lib/client.js')

const fakeReact = {
  createElement: (...args) => ({ args }),
  useState: value => [value, () => {}],
  useEffect: () => {},
  useCallback: fn => fn,
  useMemo: fn => fn(),
  useRef: value => ({ current: value }),
  useSyncExternalStore: () => undefined,
}
const fakeReactDOM = { createPortal: node => node }

const plugin = loaded.factory((name) => {
  if (name === 'react') return fakeReact
  if (name === 'react-dom') return fakeReactDOM
  throw new Error(`unexpected require: ${name}`)
})

assert.equal(loaded.id, 'dsh-session-images')
assert.equal(typeof plugin.apply, 'function')
assert.deepEqual(plugin.inject, ['slots', 'sessions', 'uiConversation', 'locale'])

const { collectImages, parseShowMeta, normalizeAttachment, normalizeCleanupSummary, fetchNotes, collectShownImagesForTurn, copyImageToClipboard } = plugin.__test

const ATTACHMENT = {
  attachmentId: 'sha256-image-1',
  mediaType: 'image/png',
  bytes: 2048,
  width: 1280,
  height: 800,
  name: 'shot.png',
}

function event(seq, type, data) {
  return { type: 'event', event: { seq, time: 1_700_000_000_000 + seq, type, data } }
}

function toolResult(seq, callId, content, meta) {
  return event(seq, 'tool/result', {
    turn: 1,
    step: 1,
    message: {
      role: 'tool',
      toolCallId: callId,
      content,
    },
    ...(meta === undefined ? {} : { meta }),
  })
}

function replacement(seq, shadowedSeqs, data = { content: [] }) {
  return {
    type: 'event',
    event: {
      seq,
      time: 1_700_000_000_000 + seq,
      type: 'user/message',
      data,
      surfaceOp: { op: 'replace', startSeq: Math.min(...shadowedSeqs), endSeq: Math.max(...shadowedSeqs) },
      sourceEventSeqs: shadowedSeqs,
    },
  }
}

function compactCheckpoint(seq, shadowedSeqs, compactionId = `compact-${seq}`) {
  return replacement(seq, shadowedSeqs, {
    role: 'user',
    source: { kind: 'compact-checkpoint', compactionId },
    content: [{ type: 'text', text: 'compacted summary' }],
  })
}

test('copyImageToClipboard writes PNG data and reports what was copied', async () => {
  const writes = []
  class ClipboardItem {
    constructor(data) {
      this.data = data
    }
  }
  const result = await copyImageToClipboard('blob:image', '/workspace/shot.png', {
    fetch: async () => ({
      ok: true,
      blob: async () => new Blob([Uint8Array.from([1, 2, 3])], { type: 'image/png' }),
    }),
    clipboard: {
      write: async (items) => {
        await items[0].data['image/png']
        writes.push(items)
      },
    },
    ClipboardItem,
  })
  assert.equal(result, 'image')
  assert.equal(writes.length, 1)
  assert.equal(writes[0].length, 1)
  assert.equal((await writes[0][0].data['image/png']).type, 'image/png')
})

test('copyImageToClipboard can copy the displayed image element without refetching', async () => {
  const writes = []
  let drawn = 0
  let fetched = false
  class ClipboardItem {
    constructor(data) {
      this.data = data
    }
  }
  const result = await copyImageToClipboard('blob:image', '/workspace/shot.png', {
    image: { complete: true, naturalWidth: 2, naturalHeight: 3 },
    fetch: async () => {
      fetched = true
      throw new Error('must not refetch the image')
    },
    document: {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ({ drawImage: () => { drawn += 1 } }),
        toBlob: callback => callback(new Blob([Uint8Array.from([4, 5])], { type: 'image/png' })),
      }),
    },
    clipboard: {
      write: async (items) => {
        await items[0].data['image/png']
        writes.push(items)
      },
    },
    ClipboardItem,
  })
  assert.equal(result, 'image')
  assert.equal(fetched, false)
  assert.equal(drawn, 1)
  assert.equal(writes.length, 1)
})

test('copyImageToClipboard converts non-PNG images through a canvas', async () => {
  const writes = []
  let drawn = 0
  let closed = false
  class ClipboardItem {
    constructor(data) {
      this.data = data
    }
  }
  const result = await copyImageToClipboard('blob:image', '/workspace/shot.jpg', {
    fetch: async () => ({
      ok: true,
      blob: async () => new Blob([Uint8Array.from([9])], { type: 'image/jpeg' }),
    }),
    createImageBitmap: async () => ({
      width: 2,
      height: 3,
      close: () => { closed = true },
    }),
    document: {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ({ drawImage: () => { drawn += 1 } }),
        toBlob: callback => callback(new Blob([Uint8Array.from([4, 5])], { type: 'image/png' })),
      }),
    },
    clipboard: {
      write: async (items) => {
        await items[0].data['image/png']
        writes.push(items)
      },
    },
    ClipboardItem,
  })
  assert.equal(result, 'image')
  assert.equal(drawn, 1)
  assert.equal(closed, true)
  assert.equal((await writes[0][0].data['image/png']).type, 'image/png')
})

test('copyImageToClipboard falls back to the image path when image clipboard is unavailable', async () => {
  let copied
  const result = await copyImageToClipboard('blob:image', '/workspace/shot.png', {
    clipboard: {
      writeText: async text => { copied = text },
    },
  })
  assert.equal(result, 'text')
  assert.equal(copied, '/workspace/shot.png')
})

test('copyImageToClipboard does not silently fall back on clipboard write errors', async () => {
  class ClipboardItem {
    constructor(data) {
      this.data = data
    }
  }
  await assert.rejects(copyImageToClipboard('blob:image', '/workspace/shot.png', {
    fetch: async () => ({
      ok: true,
      blob: async () => new Blob([Uint8Array.from([1, 2, 3])], { type: 'image/png' }),
    }),
    clipboard: {
      write: async () => { throw new Error('clipboard denied') },
      writeText: async () => {},
    },
    ClipboardItem,
  }), /clipboard denied/u)
})

test('normalizeAttachment narrows a durable reference', () => {
  assert.deepEqual(normalizeAttachment(ATTACHMENT), ATTACHMENT)
  assert.deepEqual(
    normalizeAttachment({ ...ATTACHMENT, originalDimensions: { width: 2560, height: 1600 } }).originalDimensions,
    { width: 2560, height: 1600 },
  )
  assert.equal(normalizeAttachment({ ...ATTACHMENT, mediaType: 'image/svg+xml' }), null)
  assert.equal(normalizeAttachment({ ...ATTACHMENT, width: 0 }), null)
  assert.equal(normalizeAttachment({ ...ATTACHMENT, attachmentId: '' }), null)
  assert.equal(normalizeAttachment(null), null)
})

test('parseShowMeta accepts only the current marker and a complete attachment', () => {
  const meta = {
    kind: 'dsh-session-image',
    version: 1,
    path: '/workspace/shot.png',
    attachment: ATTACHMENT,
    caption: ' 首页截图 ',
    title: ' 首页 ',
  }
  assert.deepEqual(parseShowMeta(meta), {
    attachment: ATTACHMENT,
    path: '/workspace/shot.png',
    caption: '首页截图',
    title: '首页',
  })
  assert.equal(parseShowMeta({ ...meta, version: 2 }), null)
  assert.equal(parseShowMeta({ ...meta, kind: 'other' }), null)
  assert.equal(parseShowMeta({ ...meta, attachment: { ...ATTACHMENT, bytes: -1 } }), null)
  assert.equal(parseShowMeta('not json'), null)
})

test('collectImages folds model-shown, tool, user, and assistant images in log order', () => {
  const entries = [
    event(1, 'user/message', {
      role: 'user',
      source: { kind: 'user' },
      content: [
        { type: 'text', text: 'look' },
        { type: 'image', attachment: { ...ATTACHMENT, attachmentId: 'user-1', name: 'user.png' } },
      ],
    }),
    event(2, 'tool/call', { turn: 1, step: 1, callId: 'call-read', name: 'read_image', arguments: '{}' }),
    toolResult(3, 'call-read', [
      { type: 'text', text: '<path>/workspace/read.png</path>' },
      { type: 'image', attachment: { ...ATTACHMENT, attachmentId: 'read-1', name: 'read.png' } },
    ], { path: '/workspace/read.png' }),
    event(4, 'tool/call', { turn: 1, step: 1, callId: 'call-show', name: 'show_image', arguments: '{}' }),
    toolResult(5, 'call-show', [{ type: 'text', text: 'Displayed image /workspace/shot.png' }], {
      kind: 'dsh-session-image',
      version: 1,
      path: '/workspace/shot.png',
      attachment: ATTACHMENT,
      caption: '首页截图',
      title: '首页',
    }),
    event(6, 'assistant/message', {
      turn: 1,
      step: 2,
      message: {
        role: 'assistant',
        content: [{ type: 'image', attachment: { ...ATTACHMENT, attachmentId: 'assistant-1', name: 'generated.png' } }],
      },
      stream: [],
    }),
  ]

  const images = collectImages(entries)
  assert.deepEqual(images.map(image => image.source), ['user', 'tool', 'shown', 'assistant'])
  assert.deepEqual(images.map(image => image.attachment.attachmentId), ['user-1', 'read-1', 'sha256-image-1', 'assistant-1'])
  assert.equal(images[1].toolName, 'read_image')
  assert.equal(images[1].path, '/workspace/read.png')
  assert.equal(images[2].caption, '首页截图')
  assert.equal(images[2].title, '首页')
  assert.equal(images[2].toolName, 'show_image')
  assert.deepEqual(images.map(image => image.seq), [1, 3, 5, 6])
})

test('collectImages attributes every image to the Turn that contains it', () => {
  const image = (id) => ({ type: 'image', attachment: { ...ATTACHMENT, attachmentId: id } })
  const entries = [
    event(1, 'turn/start', { turn: 4 }),
    event(2, 'user/message', {
      role: 'user',
      source: { kind: 'user' },
      content: [image('user-turn-4')],
    }),
    event(3, 'tool/result', {
      turn: 4,
      step: 1,
      message: { role: 'tool', toolCallId: 'call-read', content: [image('read-turn-4')] },
      meta: { path: '/workspace/read.png' },
    }),
    event(4, 'turn/start', { turn: 5 }),
    event(5, 'tool/ptc-dispatch', {
      name: 'read_image',
      subCallId: 'sub-read',
      content: [image('ptc-turn-5')],
      meta: { path: '/workspace/ptc.png' },
    }),
    event(6, 'tool/result', {
      turn: 5,
      step: 1,
      message: {
        role: 'tool',
        toolCallId: 'call-show',
        content: [{ type: 'text', text: 'Displayed image' }],
      },
      meta: {
        kind: 'dsh-session-image',
        version: 1,
        path: '/workspace/shown.png',
        attachment: { ...ATTACHMENT, attachmentId: 'shown-turn-5' },
      },
    }),
  ]
  const images = collectImages(entries)
  assert.deepEqual(
    images.map(image => image.attachment.attachmentId),
    ['user-turn-4', 'read-turn-4', 'ptc-turn-5', 'shown-turn-5'],
  )
  assert.deepEqual(images.map(image => image.turn), [4, 4, 5, 5])
})

test('collectImages maps a first-page user image forward to its Turn', () => {
  const entries = [
    event(1, 'user/message', {
      role: 'user',
      source: { kind: 'user' },
      content: [{ type: 'image', attachment: { ...ATTACHMENT, attachmentId: 'early-user' } }],
    }),
    event(2, 'turn/start', { turn: 7 }),
    event(3, 'assistant/message', {
      turn: 7,
      step: 1,
      message: { role: 'assistant', content: [{ type: 'image', attachment: { ...ATTACHMENT, attachmentId: 'assistant-turn-7' } }] },
    }),
  ]
  assert.deepEqual(collectImages(entries).map(image => image.turn), [7, 7])
})

test('collectImages ignores malformed show metadata and falls back to result image blocks', () => {
  const entries = [
    toolResult(1, 'call-show', [
      { type: 'image', attachment: { ...ATTACHMENT, attachmentId: 'fallback-1' } },
    ], { kind: 'dsh-session-image', version: 99, attachment: ATTACHMENT }),
  ]
  const images = collectImages(entries)
  assert.equal(images.length, 1)
  assert.equal(images[0].source, 'tool')
  assert.equal(images[0].attachment.attachmentId, 'fallback-1')
})

test('collectImages keeps repeated images and orders siblings inside one result', () => {
  const entries = [
    toolResult(7, 'call-x', [
      { type: 'image', attachment: { ...ATTACHMENT, attachmentId: 'a' } },
      { type: 'image', attachment: { ...ATTACHMENT, attachmentId: 'b' } },
      { type: 'image', attachment: { ...ATTACHMENT, attachmentId: 'a' } },
    ]),
  ]
  const images = collectImages(entries)
  assert.deepEqual(images.map(image => image.attachment.attachmentId), ['a', 'b', 'a'])
  assert.deepEqual(images.map(image => image.index), [0, 1, 2])
  assert.equal(new Set(images.map(image => image.key)).size, 3)
})

test('collectImages tolerates incomplete entries', () => {
  const entries = [
    null,
    {},
    { type: 'transient', event: { seq: 1, type: 'assistant/live-chunk', data: {} } },
    event(2, 'user/message', { role: 'user', source: { kind: 'plugin' }, content: [{ type: 'image', attachment: ATTACHMENT }] }),
  ]
  assert.deepEqual(collectImages(entries), [])
})

test('collectImages folds nested PTC dispatch results too', () => {
  const meta = {
    kind: 'dsh-session-image',
    version: 1,
    path: '/workspace/nested.png',
    attachment: { ...ATTACHMENT, attachmentId: 'nested-shown' },
    caption: '嵌套展示',
  }
  const entries = [
    event(10, 'tool/ptc-dispatch', {
      rootCallId: 'root',
      parentCallId: 'parent',
      subCallId: 'sub-show',
      name: 'show_image',
      arguments: {},
      isError: false,
      content: [{ type: 'text', text: 'Displayed image' }],
      meta,
    }),
    event(11, 'tool/ptc-dispatch', {
      rootCallId: 'root',
      parentCallId: 'parent',
      subCallId: 'sub-read',
      name: 'read_image',
      arguments: {},
      isError: false,
      content: [{ type: 'image', attachment: { ...ATTACHMENT, attachmentId: 'nested-read' } }],
      meta: { path: '/workspace/nested-read.png' },
    }),
  ]
  const images = collectImages(entries)
  assert.deepEqual(images.map(image => image.source), ['shown', 'tool'])
  assert.deepEqual(images.map(image => image.attachment.attachmentId), ['nested-shown', 'nested-read'])
  assert.equal(images[0].caption, '嵌套展示')
  assert.equal(images[1].toolName, 'read_image')
  assert.equal(images[1].path, '/workspace/nested-read.png')
})

const { normalizeNotes, noteMessage, MAX_NOTE_LENGTH } = plugin.__test

test('fetchNotes dedupes concurrent Chat nodes and caches one Session snapshot', async () => {
  const previousFetch = globalThis.fetch
  let calls = 0
  globalThis.fetch = async (url) => {
    calls += 1
    assert.match(String(url), /sessionId=session-note-cache/)
    return new Response(JSON.stringify({
      ok: true,
      notes: { 'sha256-image-1': { text: 'cached note', updatedAt: 42 } },
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  try {
    const [first, second] = await Promise.all([
      fetchNotes('session-note-cache'),
      fetchNotes('session-note-cache'),
    ])
    assert.equal(calls, 1)
    assert.equal(first['sha256-image-1'].text, 'cached note')
    assert.equal(second['sha256-image-1'].text, 'cached note')
    const third = await fetchNotes('session-note-cache')
    assert.equal(calls, 1)
    assert.equal(third['sha256-image-1'].text, 'cached note')
  } finally {
    globalThis.fetch = previousFetch
  }
})

test('collectShownImagesForTurn shares one turn index per snapshot', () => {
  const entries = [
    event(1, 'turn/start', { turn: 1 }),
    toolResult(2, 'call-1', [], {
      kind: 'dsh-session-image', version: 1, path: '/w/a.png', attachment: ATTACHMENT,
    }),
  ]
  const first = collectShownImagesForTurn(entries, 1)
  const second = collectShownImagesForTurn(entries, 1)
  assert.equal(first, second)
  assert.equal(first.length, 1)
})

test('normalizeCleanupSummary keeps grouped per-Session details', () => {
  const summary = normalizeCleanupSummary({
    archived: { sessions: 1, images: 2, bytes: 100 },
    deleted: { sessions: 1, images: 1, bytes: 50 },
    total: { sessions: 2, images: 3, bytes: 150 },
    archivedSessions: [{
      id: 'session-a', images: 2, bytes: 100, cwd: '/workspace', title: 'First prompt', createdAt: 1234,
    }],
    deletedSessions: [{ id: 'session-d', images: 1, bytes: 50 }],
    skippedActive: 2,
    archiveRegistryAvailable: true,
  })
  assert.deepEqual(summary.archivedSessions, [{
    id: 'session-a', kind: 'archived', images: 2, bytes: 100, cwd: '/workspace', title: 'First prompt', createdAt: 1234,
  }])
  assert.deepEqual(summary.deletedSessions, [{
    id: 'session-d', kind: 'deleted', images: 1, bytes: 50, cwd: '', title: '', createdAt: 0,
  }])
  assert.deepEqual(summary.total, { sessions: 2, images: 3, bytes: 150 })
  assert.equal(summary.skippedActive, 2)
})

test('normalizeNotes trims valid notes and ignores malformed entries', () => {
  const notes = normalizeNotes({
    'a': { text: '  首页按钮偏左  ', updatedAt: 12 },
    'b': { text: '   ' },
    'c': { text: 42 },
    'd': null,
    '__proto__': { text: 'safe' },
    'e': { text: 'x'.repeat(MAX_NOTE_LENGTH + 1) },
  })
  assert.deepEqual({ ...notes }, {
    'a': { text: '首页按钮偏左', updatedAt: 12 },
  })
  assert.equal(Object.hasOwn(notes, '__proto__'), false)
  assert.equal(Object.getPrototypeOf(notes), null)
  assert.deepEqual({ ...normalizeNotes(null) }, {})
})

test('noteMessage includes the image path and the user note', () => {
  const text = noteMessage({
    path: '/workspace/shot.png',
    attachment: { name: 'shot.png' },
  }, '  标题偏左  ', (key, params) => key === 'notes.sendPrefix' ? `图片备注（${params.path}）：` : key)
  assert.equal(text, '图片备注（/workspace/shot.png）：\n标题偏左')
})

test('collectShownImagesForTurn keeps only show_image results for the requested turn', () => {
  const showMeta = {
    kind: 'dsh-session-image',
    version: 1,
    path: '/workspace/shot.png',
    attachment: { ...ATTACHMENT, attachmentId: 'turn-image' },
    caption: '本轮截图',
  }
  const entries = [
    event(1, 'turn/start', { turn: 2 }),
    event(2, 'tool/result', {
      turn: 2,
      step: 1,
      message: { role: 'tool', toolCallId: 'call-show', content: [{ type: 'text', text: 'shown' }] },
      meta: showMeta,
    }),
    event(3, 'tool/result', {
      turn: 2,
      step: 1,
      message: { role: 'tool', toolCallId: 'call-read', content: [{ type: 'image', attachment: { ...ATTACHMENT, attachmentId: 'read-image' } }] },
      meta: { path: '/workspace/read.png' },
    }),
    event(4, 'tool/ptc-dispatch', {
      rootCallId: 'root',
      parentCallId: 'parent',
      subCallId: 'sub',
      name: 'show_image',
      arguments: {},
      isError: false,
      content: [{ type: 'text', text: 'nested' }],
      meta: { ...showMeta, path: '/workspace/nested.png', attachment: { ...ATTACHMENT, attachmentId: 'nested-image' } },
    }),
  ]
  const images = collectShownImagesForTurn(entries, 2)
  assert.deepEqual(images.map(image => image.attachment.attachmentId), ['turn-image', 'nested-image'])
  assert.deepEqual(images.map(image => image.path), ['/workspace/shot.png', '/workspace/nested.png'])
  assert.equal(images[0].caption, '本轮截图')
  assert.deepEqual(collectShownImagesForTurn(entries, 1), [])
})

const { createShowImageNodeDefinition, showImageNodeData } = plugin.__test

test('show_image Conversation Definition builds a visible Turn-level inline node', () => {
  const meta = {
    kind: 'dsh-session-image',
    version: 1,
    path: '/workspace/shot.png',
    attachment: { ...ATTACHMENT, attachmentId: 'inline-image' },
    caption: '中间截图',
    title: '控制台',
  }
  const event = {
    type: 'tool/result',
    seq: 42,
    time: 1760000042000,
    data: {
      turn: 1,
      step: 2,
      message: { role: 'tool', toolCallId: 'call-inline', content: [{ type: 'text', text: 'shown' }] },
      meta,
    },
  }
  const definition = createShowImageNodeDefinition()
  assert.equal(definition.kind, 'session-image')
  assert.deepEqual(definition.match(event), { id: 'show-image:42', role: 'start' })
  assert.equal(definition.match({ ...event, data: { ...event.data, meta: { path: '/workspace/read.png' } } }), null)
  const data = showImageNodeData(event)
  assert.equal(data.caption, '中间截图')
  const inlineMeta = { ...meta, placement: 'inline' }
  const inlineEvent = { ...event, data: { ...event.data, meta: inlineMeta } }
  assert.equal(showImageNodeData(inlineEvent), null)
  assert.equal(definition.match(inlineEvent), null)
  const node = definition.buildViewNode({
    key: 'node-key',
    id: 'node-id',
    start: { event, location: { kind: 'step', turn: { turn: 1 }, step: { turn: 1, step: 2 } } },
    matches: [],
    state: data,
  })
  assert.equal(node.kind, 'session-image')
  assert.equal(node.visibility, 'visible')
  assert.equal(node.groupTree, 'turn')
  assert.equal(node.anchorSeq, 42)
  assert.equal(node.data.attachment.attachmentId, 'inline-image')
})

const { collectShadowedSeqs, collectImageShadowState } = plugin.__test

const showMeta = (id) => ({
  kind: 'dsh-session-image',
  version: 1,
  path: `/workspace/${id}.png`,
  attachment: { ...ATTACHMENT, attachmentId: id },
})

test('compact keeps user and show_image, but removes read images from the gallery', () => {
  const entries = [
    event(1, 'turn/start', { turn: 1 }),
    event(2, 'user/message', {
      role: 'user',
      source: { kind: 'user' },
      content: [{ type: 'image', attachment: { ...ATTACHMENT, attachmentId: 'user-compact' } }],
    }),
    toolResult(3, 'read', [{ type: 'image', attachment: { ...ATTACHMENT, attachmentId: 'read-compact' } }]),
    toolResult(4, 'show-dead', [{ type: 'text', text: 'shown' }], showMeta('shown-compact')),
    toolResult(5, 'show-live', [{ type: 'text', text: 'shown' }], showMeta('shown-live')),
    compactCheckpoint(6, [2, 3, 4]),
  ]
  const state = collectImageShadowState(entries)
  assert.deepEqual([...state.shadowed].sort((a, b) => a - b), [2, 3, 4])
  assert.deepEqual([...state.preserved].sort((a, b) => a - b), [2, 3, 4])
  assert.deepEqual([...collectShadowedSeqs(entries)].sort((a, b) => a - b), [2, 3, 4])
  assert.deepEqual(
    collectImages(entries).map(image => image.attachment.attachmentId),
    ['user-compact', 'shown-compact', 'shown-live'],
  )
  assert.deepEqual(
    collectShownImagesForTurn(entries, 1).map(image => image.attachment.attachmentId),
    ['shown-live'],
  )
})

test('rewind removes every shadowed image from the gallery, including user and shown images', () => {
  const entries = [
    event(1, 'user/message', {
      role: 'user',
      source: { kind: 'user' },
      content: [{ type: 'image', attachment: { ...ATTACHMENT, attachmentId: 'user-rewound' } }],
    }),
    toolResult(2, 'show', [{ type: 'text', text: 'shown' }], showMeta('shown-rewound')),
    replacement(3, [1, 2]),
  ]
  assert.deepEqual([...collectImageShadowState(entries).generalShadowed].sort((a, b) => a - b), [1, 2])
  assert.deepEqual(collectImages(entries), [])
})

test('tool-result prune keeps the live replacement instead of the shadowed original', () => {
  const meta = showMeta('pruned-show')
  const original = toolResult(2, 'show', [{ type: 'text', text: 'shown' }], meta)
  const replacementResult = toolResult(4, 'show', [{ type: 'text', text: 'shown' }], meta)
  replacementResult.event.surfaceOp = { op: 'replace', startSeq: 2, endSeq: 2 }
  replacementResult.event.sourceEventSeqs = [2]
  const entries = [
    event(1, 'turn/start', { turn: 1 }),
    original,
    event(3, 'compaction/prune', { shadowedSeqs: [2], shadowedRange: { start: 2, end: 2 } }),
    replacementResult,
  ]
  assert.deepEqual(collectImages(entries).map(image => image.seq), [4])
  assert.deepEqual(collectShownImagesForTurn(entries, 1).map(image => image.seq), [4])
})

test('nested compaction keeps a user image until a later rewind removes the checkpoint', () => {
  const user = event(1, 'user/message', {
    role: 'user',
    source: { kind: 'user' },
    content: [{ type: 'image', attachment: { ...ATTACHMENT, attachmentId: 'nested-user' } }],
  })
  const first = compactCheckpoint(3, [1], 'c1')
  const second = compactCheckpoint(5, [3], 'c2')
  assert.deepEqual(
    collectImages([user, first, second]).map(image => image.attachment.attachmentId),
    ['nested-user'],
  )
  const rewound = replacement(7, [5])
  assert.deepEqual(collectImages([user, first, second, rewound]), [])
})
