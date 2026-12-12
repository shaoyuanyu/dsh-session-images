import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  CLEANUP_ROUTE,
  MAX_NOTE_LENGTH,
  NOTES_ROUTE,
  createCleanupHandler,
  createNotesHandler,
  createNotesStore,
  inject as hostInject,
} from '../lib/index.js'

async function withStore(options, fn) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-session-images-notes-'))
  try {
    const store = createNotesStore({ root, now: () => 1234, ...options })
    await fn(store, root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

function post(body) {
  return new Request('http://127.0.0.1/api/session-images/notes', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

test('notes: set, list, update, and delete are durable and Session-scoped', async () => {
  await withStore({}, async (store) => {
    assert.deepEqual({ ...(await store.list('session-a')) }, {})
    const first = await store.set('session-a', 'sha256:image-1', '  首页按钮偏左  ')
    assert.deepEqual(first.note, { text: '首页按钮偏左', updatedAt: 1234 })
    assert.deepEqual({ ...(await store.list('session-a')) }, {
      'sha256:image-1': { text: '首页按钮偏左', updatedAt: 1234 },
    })
    assert.deepEqual({ ...(await store.list('session-b')) }, {})

    await store.set('session-a', 'sha256:image-1', '标题字号需要加大')
    assert.equal((await store.list('session-a'))['sha256:image-1'].text, '标题字号需要加大')

    await store.set('session-a', 'sha256:image-1', '   ')
    assert.deepEqual({ ...(await store.list('session-a')) }, {})
  })
})

test('notes: deleteMany removes a batch with one sidecar rewrite', async () => {
  await withStore({}, async (store, root) => {
    await store.set('session-a', 'image-1', 'one')
    await store.set('session-a', 'image-2', 'two')
    await store.set('session-a', 'image-3', 'three')
    const result = await store.deleteMany('session-a', ['image-1', 'image-3', 'missing'])
    assert.deepEqual(result, { removed: 2 })
    assert.deepEqual({ ...(await store.list('session-a')) }, {
      'image-2': { text: 'two', updatedAt: 1234 },
    })
    const digest = createHash('sha256').update('session-a', 'utf8').digest('hex')
    assert.equal((await readFile(join(root, `${digest}.json`), 'utf8')).includes('image-1'), false)
    assert.deepEqual(await store.deleteMany('session-a', ['image-2']), { removed: 1 })
    await assert.rejects(readFile(join(root, `${digest}.json`)))
    assert.deepEqual({ ...(await store.list('session-a')) }, {})
  })
})

test('notes: values with a __proto__ key stay ordinary own properties', async () => {
  await withStore({}, async (store) => {
    await store.set('session-a', '__proto__', 'safe')
    const notes = await store.list('session-a')
    assert.equal(Object.hasOwn(notes, '__proto__'), true)
    assert.equal(notes['__proto__'].text, 'safe')
    assert.equal(Object.getPrototypeOf(notes), null)
  })
})

test('notes: a corrupt sidecar reads as empty instead of failing', async () => {
  await withStore({}, async (store, root) => {
    const digest = createHash('sha256').update('session-a', 'utf8').digest('hex')
    await writeFile(join(root, `${digest}.json`), '{not json', 'utf8')
    assert.deepEqual({ ...(await store.list('session-a')) }, {})
  })
})

test('notes route: GET and POST round-trip with owner-shaped JSON', async () => {
  await withStore({}, async (store) => {
    const handler = createNotesHandler(store)
    const get = await handler(new Request('http://127.0.0.1/api/session-images/notes?sessionId=session-a'))
    assert.equal(get.status, 200)
    assert.deepEqual(await get.json(), { ok: true, notes: {} })

    const set = await handler(post({ sessionId: 'session-a', attachmentId: 'sha256:image-1', text: '按钮偏左' }))
    assert.equal(set.status, 200)
    assert.deepEqual((await set.json()).note, { text: '按钮偏左', updatedAt: 1234 })

    const read = await handler(new Request('http://127.0.0.1/api/session-images/notes?sessionId=session-a'))
    assert.deepEqual((await read.json()).notes, { 'sha256:image-1': { text: '按钮偏左', updatedAt: 1234 } })

    const remove = await handler(post({ sessionId: 'session-a', attachmentId: 'sha256:image-1', text: '' }))
    assert.equal(remove.status, 200)
    assert.equal((await remove.json()).note, null)
  })
})

test('notes route: rejects malformed ids, bodies, overlong notes, and unknown methods', async () => {
  await withStore({ maxNotes: 2 }, async (store) => {
    const handler = createNotesHandler(store)
    assert.equal((await handler(new Request('http://127.0.0.1/api/session-images/notes'))).status, 400)
    assert.equal((await handler(new Request('http://127.0.0.1/api/session-images/notes?sessionId=' + 'x'.repeat(201)))).status, 400)
    assert.equal((await handler(post({ sessionId: 's', attachmentId: 'a', text: 42 }))).status, 400)
    assert.equal((await handler(post({ sessionId: 's', attachmentId: '', text: 'x' }))).status, 400)
    assert.equal((await handler(post({ sessionId: 's', attachmentId: 'a', text: 'x'.repeat(MAX_NOTE_LENGTH + 1) }))).status, 400)
    assert.equal((await handler(post({ sessionId: 's', attachmentId: 'a', text: 'x' }))).status, 200)
    assert.equal((await handler(post({ sessionId: 's', attachmentId: 'b', text: 'y' }))).status, 200)
    assert.equal((await handler(post({ sessionId: 's', attachmentId: 'c', text: 'z' }))).status, 413)
    assert.equal((await handler(new Request('http://127.0.0.1/api/session-images/notes', { method: 'DELETE' }))).status, 405)
  })
})

test('notes route path is the documented exact path', () => {
  assert.equal(NOTES_ROUTE, '/api/session-images/notes')
})

test('host inject declares sessions for cleanup initialization', () => {
  assert.ok(hostInject.includes('sessions'))
})

test('apply registers the notes route for the Web connection service', async () => {
  const registrations = []
  const scope = {
    tools: { register() {} },
    connection: {
      fetch: {
        register(route) {
          registrations.push(route)
          return async () => {}
        },
      },
    },
    effect(fn) {
      const dispose = fn()
      return () => { if (typeof dispose === 'function') dispose() }
    },
  }
  const ctx = {
    inject(names, callback) {
      if (names.includes('attachments') || names.includes('connection')) callback(scope)
    },
  }
  const { apply } = await import('../lib/index.js')
  apply(ctx)
  assert.equal(registrations.length, 2)
  const notesRoute = registrations.find(route => route.path === '/api/session-images/notes')
  const cleanupRoute = registrations.find(route => route.path === CLEANUP_ROUTE)
  assert.equal(notesRoute.path, '/api/session-images/notes')
  assert.deepEqual([...notesRoute.methods], ['GET', 'POST'])
  assert.equal(notesRoute.requestBody, 'buffered')
  assert.equal(typeof notesRoute.fetch, 'function')
  assert.equal(CLEANUP_ROUTE, '/api/session-images/cleanup')
  assert.equal(cleanupRoute.path, '/api/session-images/cleanup')
  assert.deepEqual([...cleanupRoute.methods], ['GET', 'POST'])
  assert.equal(cleanupRoute.requestBody, 'buffered')
  assert.equal(typeof cleanupRoute.fetch, 'function')
})

test('cleanup route exposes a summary and requires explicit confirmation', async () => {
  const summary = {
    archived: { sessions: 1, images: 2, bytes: 100 },
    deleted: { sessions: 0, images: 0, bytes: 0 },
    total: { sessions: 1, images: 2, bytes: 100 },
    skippedActive: 0,
    archiveRegistryAvailable: true,
  }
  let cleanups = 0
  const selections = []
  const summaryReads = []
  const handler = createCleanupHandler(() => ({
    cleanupSummary: async (options) => {
      summaryReads.push(options)
      return { summary }
    },
    manualCleanup: async (options) => {
      cleanups += 1
      selections.push(options)
      return {
        summary,
        removed: { sessions: 1, images: 2, attachments: 2, bytes: 100, previews: 0, notes: 1, failed: 0 },
      }
    },
  }))
  const getResponse = await handler(new Request('http://localhost/api/session-images/cleanup', { method: 'GET' }))
  assert.equal(getResponse.status, 200)
  assert.deepEqual((await getResponse.json()).summary, summary)
  assert.deepEqual(summaryReads[0], { refresh: false })
  const refreshResponse = await handler(new Request('http://localhost/api/session-images/cleanup?refresh=1', { method: 'GET' }))
  assert.equal(refreshResponse.status, 200)
  assert.deepEqual(summaryReads[1], { refresh: true })
  const unconfirmed = await handler(new Request('http://localhost/api/session-images/cleanup', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({}),
  }))
  assert.equal(unconfirmed.status, 400)
  assert.equal(cleanups, 0)
  const confirmed = await handler(new Request('http://localhost/api/session-images/cleanup', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ confirm: true }),
  }))
  assert.equal(confirmed.status, 200)
  const body = await confirmed.json()
  assert.equal(body.removed.attachments, 2)
  assert.equal(cleanups, 1)
  assert.deepEqual(selections[0], {})

  const archivedOnly = await handler(new Request('http://localhost/api/session-images/cleanup', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ confirm: true, groups: ['archived'] }),
  }))
  assert.equal(archivedOnly.status, 200)
  assert.deepEqual(selections[1], { groups: ['archived'] })

  const selected = await handler(new Request('http://localhost/api/session-images/cleanup', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ confirm: true, sessionIds: ['session-a', 'session-b'] }),
  }))
  assert.equal(selected.status, 200)
  assert.deepEqual(selections[2], { sessionIds: ['session-a', 'session-b'] })

  const invalidGroup = await handler(new Request('http://localhost/api/session-images/cleanup', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ confirm: true, groups: ['archived', 'unknown'] }),
  }))
  assert.equal(invalidGroup.status, 400)
  assert.equal((await invalidGroup.json()).error, 'invalid cleanup groups')
  const invalidIds = await handler(new Request('http://localhost/api/session-images/cleanup', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ confirm: true, sessionIds: [] }),
  }))
  assert.equal(invalidIds.status, 400)
  assert.equal((await invalidIds.json()).error, 'invalid cleanup session ids')
  assert.equal(cleanups, 3)
  assert.equal((await createCleanupHandler(() => undefined)(new Request('http://localhost/api/session-images/cleanup', { method: 'GET' }))).status, 503)
})

test('apply initializes cleanup even when only the attachments service is available', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-session-images-apply-cleanup-'))
  const previousHome = process.env.DSH_HOME
  const routes = []
  const disposers = []
  const attachments = {
    imageHostPath() { return undefined },
  }
  const scope = {
    get(name) {
      throw new Error(`injected scope cannot resolve ${name}`)
    },
    tools: { register() {} },
    on() { return () => {} },
    systemPrompt: {
      getSectionOrder() { return 0 },
      section() { return () => {} },
    },
    connection: {
      fetch: {
        register(route) {
          routes.push(route)
          return () => {}
        },
      },
    },
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') disposers.push(dispose)
      return () => { if (typeof dispose === 'function') dispose() }
    },
  }
  const ctx = {
    inject(_names, callback) { callback(scope) },
    get(name) {
      if (name === 'attachments') return attachments
      if (name === 'workspaceRegistry') return { archivedSessionIds: [] }
      if (name === 'sessions') return { list: () => [] }
      return undefined
    },
    get sessions() {
      throw new Error('cannot get property sessions without inject')
    },
  }
  process.env.DSH_HOME = root
  try {
    const { apply } = await import('../lib/index.js')
    apply(ctx)
    const cleanupRoute = routes.find(route => route.path === CLEANUP_ROUTE)
    assert.equal(typeof cleanupRoute?.fetch, 'function')
    const response = await cleanupRoute.fetch(new Request('http://localhost/api/session-images/cleanup', { method: 'GET' }))
    assert.equal(response.status, 200)
    const body = await response.json()
    assert.equal(body.ok, true)
    assert.equal(body.summary.total.images, 0)
  } finally {
    for (const dispose of disposers.reverse()) {
      try { dispose() } catch {}
    }
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    await rm(root, { recursive: true, force: true })
  }
})
