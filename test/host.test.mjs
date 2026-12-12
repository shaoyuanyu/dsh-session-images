import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  META_KIND,
  META_VERSION,
  createShowImageTool,
  imageMediaTypeForPath,
  sniffImageMediaType,
} from '../lib/index.js'

const SIGNAL = new AbortController().signal
const PNG_BYTES = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])

function attachmentRef(overrides = {}) {
  return {
    attachmentId: 'sha256-abc',
    mediaType: 'image/png',
    bytes: PNG_BYTES.byteLength,
    width: 1280,
    height: 800,
    name: 'shot.png',
    ...overrides,
  }
}

function createContext(overrides = {}) {
  const saved = []
  const attachments = {
    imageLimits: {
      maxImageBytes: 10 * 1024 * 1024,
      maxImagesPerMessage: 8,
      maxMessageImageBytes: 20 * 1024 * 1024,
      maxImagePixels: 40_000_000,
      maxImageDimension: 8192,
      mediaTypes: ['image/png', 'image/jpeg', 'image/webp', 'image/gif'],
    },
    async saveImage(input) {
      saved.push(input)
      if (overrides.saveError !== undefined) throw overrides.saveError
      return attachmentRef({ name: input.name, mediaType: input.mediaType, bytes: input.data.byteLength })
    },
  }
  const fs = {
    async resolve(path, options) {
      if (overrides.resolveError !== undefined) throw overrides.resolveError
      if (overrides.missing === true) return { targetKey: 'missing', displayPath: '/workspace/missing.png' }
      return { targetKey: 'target', displayPath: `/workspace/${path.split('/').pop()}`, options }
    },
    async stat() {
      if (overrides.missing === true) return undefined
      return { type: overrides.statType ?? 'file', version: 1, size: PNG_BYTES.byteLength }
    },
    async readBytes() {
      if (overrides.readError !== undefined) throw overrides.readError
      return overrides.bytes ?? PNG_BYTES
    },
    processPath(target) {
      return target.displayPath
    },
  }
  if (overrides.fs !== undefined) Object.assign(fs, overrides.fs)
  const ctx = {
    fs,
    get(name) {
      return name === 'attachments' ? attachments : undefined
    },
    workingDirectory: {
      async ensure() {
        return '/workspace'
      },
    },
  }
  return { ctx, attachments, saved, fs }
}

test('imageMediaTypeForPath accepts the four supported formats case-insensitively', () => {
  assert.equal(imageMediaTypeForPath('shot.PNG'), 'image/png')
  assert.equal(imageMediaTypeForPath('shot.jpeg'), 'image/jpeg')
  assert.equal(imageMediaTypeForPath('shot.webp'), 'image/webp')
  assert.equal(imageMediaTypeForPath('shot.gif'), 'image/gif')
  assert.equal(imageMediaTypeForPath('shot.svg'), undefined)
  assert.equal(imageMediaTypeForPath('shot'), undefined)
})

test('sniffImageMediaType detects PNG/JPEG/GIF/WebP signatures', () => {
  assert.equal(sniffImageMediaType(PNG_BYTES), 'image/png')
  assert.equal(sniffImageMediaType(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg')
  assert.equal(sniffImageMediaType(new TextEncoder().encode('GIF89a....')), 'image/gif')
  assert.equal(sniffImageMediaType(new TextEncoder().encode('RIFF0000WEBP')), 'image/webp')
  assert.equal(sniffImageMediaType(new TextEncoder().encode('not an image')), undefined)
})

test('show_image commits the attachment and returns durable display metadata', async () => {
  const { ctx, saved } = createContext()
  const tool = createShowImageTool(ctx)
  const value = await tool.execute(
    { file_path: 'screenshots/shot.png', caption: '  首页截图  ', title: ' 首页 ' },
    { agent: { id: 'agent' }, signal: SIGNAL },
  )

  assert.equal(saved.length, 1)
  assert.equal(saved[0].mediaType, 'image/png')
  assert.equal(saved[0].name, 'shot.png')
  assert.equal(value.path, '/workspace/shot.png')
  assert.equal(value.caption, '首页截图')
  assert.equal(value.title, '首页')
  assert.equal(value.attachment.attachmentId, 'sha256-abc')
  assert.equal(value.attachment.width, 1280)

  const meta = tool.output.presentationMeta({}, value)
  assert.deepEqual(meta, {
    kind: META_KIND,
    version: META_VERSION,
    path: '/workspace/shot.png',
    attachment: value.attachment,
    caption: '首页截图',
    title: '首页',
    placement: 'card',
    size: 'medium',
  })

  const rendered = tool.output.render({}, value)
  assert.equal(rendered.length, 1)
  assert.match(rendered[0].text, /Displayed image \/workspace\/shot\.png/)
  assert.match(rendered[0].text, /1280x800/)
  assert.match(rendered[0].text, /首页截图/)
})

test('show_image reports the Session and preview to the managed index hook', async () => {
  const { ctx } = createContext()
  const seen = []
  const tool = createShowImageTool(ctx, { onShown: record => seen.push(record) })
  await tool.execute(
    { file_path: 'shot.png', caption: '首页' },
    { agent: { id: 'session-abc', session: { id: 'session-abc' } }, signal: SIGNAL },
  )
  assert.equal(seen.length, 1)
  assert.equal(seen[0].sessionId, 'session-abc')
  assert.equal(seen[0].attachment.attachmentId, 'sha256-abc')
  assert.equal(seen[0].cwd, '/workspace')
  assert.equal(seen[0].path, '/workspace/shot.png')
  assert.equal(typeof seen[0].time, 'number')
})

test('show_image does not index PTC subcalls for manual cleanup', async () => {
  const { ctx } = createContext()
  const seen = []
  const tool = createShowImageTool(ctx, { onShown: record => seen.push(record) })
  await tool.execute(
    { file_path: 'shot.png' },
    {
      agent: { id: 'session-abc', session: { id: 'session-abc' } },
      callId: 'call-root:ptc:1',
      signal: SIGNAL,
    },
  )
  assert.equal(seen.length, 0)
})

test('show_image accepts an extension-less image by signature', async () => {
  const { ctx } = createContext()
  const tool = createShowImageTool(ctx)
  const value = await tool.execute(
    { file_path: 'screenshots/shot' },
    { agent: { id: 'agent' }, signal: SIGNAL },
  )
  assert.equal(value.attachment.mediaType, 'image/png')
})

test('show_image refuses a directory and a missing path', async () => {
  {
    const { ctx } = createContext({ statType: 'directory' })
    const tool = createShowImageTool(ctx)
    await assert.rejects(
      tool.execute({ file_path: 'shot.png' }, { agent: { id: 'agent' }, signal: SIGNAL }),
      /not a regular file/,
    )
  }
  {
    const { ctx } = createContext({ missing: true })
    const tool = createShowImageTool(ctx)
    await assert.rejects(
      tool.execute({ file_path: 'missing.png' }, { agent: { id: 'agent' }, signal: SIGNAL }),
      /not found/,
    )
  }
})

test('show_image refuses a non-image extension and non-image bytes', async () => {
  {
    const { ctx } = createContext()
    const tool = createShowImageTool(ctx)
    await assert.rejects(
      tool.execute({ file_path: 'notes.txt' }, { agent: { id: 'agent' }, signal: SIGNAL }),
      /does not declare a supported image format/,
    )
  }
  {
    // An extension-less path has no declared format, so the signature decides.
    const { ctx } = createContext({ bytes: new TextEncoder().encode('plain text') })
    const tool = createShowImageTool(ctx)
    await assert.rejects(
      tool.execute({ file_path: 'fake' }, { agent: { id: 'agent' }, signal: SIGNAL }),
      /not a supported image format/,
    )
  }
  {
    // A declared extension is still verified by the attachment store; its
    // mismatch becomes actionable copy.
    const mismatch = Object.assign(new Error('mismatch'), { code: 'IMAGE_TYPE_MISMATCH' })
    const { ctx } = createContext({ saveError: mismatch })
    const tool = createShowImageTool(ctx)
    await assert.rejects(
      tool.execute({ file_path: 'fake.png' }, { agent: { id: 'agent' }, signal: SIGNAL }),
      /declares a different image format than the bytes use/,
    )
  }
})

test('show_image validates text fields and the attachment service', async () => {
  const { ctx } = createContext()
  const tool = createShowImageTool(ctx)
  await assert.rejects(
    tool.execute({ file_path: '   ' }, { agent: { id: 'agent' }, signal: SIGNAL }),
    /file_path must be a non-empty string/,
  )
  await assert.rejects(
    tool.execute({ file_path: 'shot.png', caption: 42 }, { agent: { id: 'agent' }, signal: SIGNAL }),
    /caption must be a string/,
  )
  await assert.rejects(
    tool.execute({ file_path: 'shot.png', caption: 'x'.repeat(4001) }, { agent: { id: 'agent' }, signal: SIGNAL }),
    /caption must be at most 4000 characters/,
  )

  const noAttachments = {
    fs: ctx.fs,
    get() { return undefined },
    workingDirectory: ctx.workingDirectory,
  }
  const withoutStore = createShowImageTool(noAttachments)
  await assert.rejects(
    withoutStore.execute({ file_path: 'shot.png' }, { agent: { id: 'agent' }, signal: SIGNAL }),
    /no attachment service is mounted/,
  )
})

test('show_image maps an oversized-file read error to actionable copy', async () => {
  const error = Object.assign(new Error('too large'), { code: 'FS_TOO_LARGE' })
  const { ctx } = createContext({ readError: error })
  const tool = createShowImageTool(ctx)
  await assert.rejects(
    tool.execute({ file_path: 'shot.png' }, { agent: { id: 'agent' }, signal: SIGNAL }),
    /exceeds the deployment's image byte limit; downscale/,
  )
})

test('show_image writes a display-sized inline preview and Markdown snippet', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-session-images-inline-'))
  try {
    const { ctx, attachments } = createContext()
    ctx.workingDirectory.ensure = async () => directory
    let requested
    attachments.readImageRequest = async (_ref, options) => {
      requested = options
      return {
        data: Uint8Array.from([1, 2, 3, 4]),
        mediaType: 'image/jpeg',
      }
    }
    const tool = createShowImageTool(ctx)
    const value = await tool.execute(
      { file_path: 'shot.png', caption: '首页截图', placement: 'inline' },
      { agent: { id: 'agent' }, signal: SIGNAL },
    )
    assert.equal(typeof value.inline.path, 'string')
    assert.match(value.inline.markdown, /^!\[首页截图\]\(<.*\.jpg>\)$/u)
    assert.match(value.inline.path, /-960\.jpg$/u)
    assert.deepEqual([requested.width, requested.height], [960, 600])
    assert.equal(requested.maxImageBytes, 1024 * 1024)
    assert.equal(requested.imageTargetBytes, 1024 * 1024)
    assert.ok(requested.imageTargetBytes <= requested.maxImageBytes)
    assert.equal(requested.maxBytes, undefined)
    assert.ok(value.inline.path.startsWith(join(directory, '.dsh-session-images', 'inline')))
    assert.deepEqual([...await readFile(value.inline.path)], [1, 2, 3, 4])
    const rendered = tool.output.render({}, value)
    assert.equal(value.placement, 'inline')
    assert.match(rendered[0].text, /Inline preview Markdown/u)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})


test('show_image sizes a portrait inline preview by its long edge', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-session-images-inline-portrait-'))
  try {
    const { ctx, attachments } = createContext()
    ctx.workingDirectory.ensure = async () => directory
    attachments.saveImage = async input => ({
      ...attachmentRef({ name: input.name, mediaType: input.mediaType, bytes: input.data.byteLength }),
      width: 1280,
      height: 2832,
    })
    let requested
    attachments.readImageRequest = async (_ref, options) => {
      requested = options
      return {
        data: Uint8Array.from([5, 6, 7]),
        mediaType: 'image/jpeg',
      }
    }
    const tool = createShowImageTool(ctx)
    const value = await tool.execute(
      { file_path: 'phone.png', caption: '竖屏截图', placement: 'inline' },
      { agent: { id: 'agent' }, signal: SIGNAL },
    )
    assert.deepEqual([requested.width, requested.height], [434, 960])
    assert.equal(requested.maxImageBytes, 1024 * 1024)
    assert.equal(requested.imageTargetBytes, 1024 * 1024)
    assert.match(value.inline.path, /-960\.jpg$/u)
    assert.match(value.inline.markdown, /-960\.jpg>\)$/u)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})


test('show_image inline placement returns Markdown and suppresses the automatic row', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-session-images-inline-mode-'))
  try {
    const { ctx, attachments } = createContext()
    ctx.workingDirectory.ensure = async () => directory
    attachments.readImageRequest = async () => ({
      data: Uint8Array.from([9, 8, 7]),
      mediaType: 'image/png',
    })
    const tool = createShowImageTool(ctx)
    const value = await tool.execute(
      { file_path: 'shot.png', caption: '正文图', placement: 'inline' },
      { agent: { id: 'agent' }, signal: SIGNAL },
    )
    assert.equal(value.placement, 'inline')
    assert.match(value.inline.markdown, /^!\[正文图\]\(<.*\.png>\)$/u)
    const meta = tool.output.presentationMeta({}, value)
    assert.equal(meta.placement, 'inline')
    assert.match(tool.output.render({}, value)[0].text, /Inline placement is active/u)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
