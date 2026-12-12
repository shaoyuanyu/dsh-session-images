/**
 * Browser half of `dsh-session-images`.
 *
 * Registers two surfaces:
 *  - `conversation.view` id `session-images`: a gallery of every image in the
 *    viewed Session (model-shown screenshots, tool-read images, user uploads,
 *    assistant image blocks) with a full-size lightbox.
 *  - `tool.call.toolview` key `show_image`: an inline chat card that renders the
 *    durable attachment recorded by the Host tool.
 *
 * Loaded as a plain client bundle: it must call `window.__ModuleLoader__.load`
 * and register exactly the package name from the bundle row.
 */
window.__ModuleLoader__.load({
  id: 'dsh-session-images',
  factory(require) {
    const React = require('react')
    const ReactDOM = require('react-dom')
    const {
      useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore,
    } = React
    const h = React.createElement

    const NS = 'sessionImages'
    const STYLE_ATTR = 'data-dsh-session-images'
    const META_KIND = 'dsh-session-image'
    const META_VERSION = 1
    const MEDIA_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
    const COPY_FEEDBACK_MS = 1600
    const COPY_UNSUPPORTED = 'clipboard-image-unsupported'

    // ── locale ──────────────────────────────────────────────────────────────

    const zh = {
      'view.label': '图片',
      'view.title': '会话图片',
      'view.subtitle': '本会话的图片。compact 后保留用户发送和 show_image 展示的图片；模型读取的图片和回退后的图片按上下文清理。点击查看原图。',
      'view.emptyTitle': '还没有图片',
      'view.emptyBody': '让模型截屏后用 show_image 展示，图片就会出现在这里。',
      'view.emptyTip': '例如：「启动项目，截一张首页图给我看看」',
      'view.count': '{count} 张',
      'view.loadEarlier': '加载更早的图片',
      'view.loading': '加载中…',
      'view.latest': '跳到最新',
      'cleanup.action': '清理归档/已删除图片…',
      'cleanup.nav': '会话图片管理',
      'cleanup.settingsTitle': '会话图片管理',
      'cleanup.settingsBody': '管理本插件保存的会话图片。已归档或已删除会话的图片可以在这里统计并手动清理。',
      'cleanup.title': '清理已归档/已删除会话图片',
      'cleanup.description': '只清理本插件通过 show_image 保存、且属于已归档或已删除会话的图片。两类会话分开清理，也可以只勾选特定会话。仍被其他会话使用的附件会保留。',
      'cleanup.legacyNote': '升级前已删除且没有图片索引的 Session 无法识别，不在统计范围内。',
      'cleanup.archived': '已归档会话',
      'cleanup.deleted': '已删除会话',
      'cleanup.groupHint': '可整组清理，也可勾选具体会话后清理。',
      'cleanup.selectAll': '全选本组',
      'cleanup.clearSelection': '取消选择',
      'cleanup.selected': '已选 {sessions} 个会话 · {images} 张图片（约 {size}）',
      'cleanup.cleanArchived': '清理已归档…',
      'cleanup.cleanDeleted': '清理已删除…',
      'cleanup.cleanSelected': '清理所选…',
      'cleanup.confirmBody': '将清理 {sessions} 个会话中的 {images} 张图片，约 {size}。此操作不可撤销。',
      'cleanup.confirmSelected': '确认清理',
      'cleanup.sessionFallback': '未命名会话',
      'cleanup.groupEmpty': '没有可清理的会话。',
      'cleanup.selectSession': '选择会话 {id}',
      'cleanup.noSelection': '勾选具体会话，或使用上面的整组清理。',
      'cleanup.sessions': '{count} 个会话',
      'cleanup.images': '{count} 张图片',
      'cleanup.bytes': '约 {size}',
      'cleanup.total': '共 {sessions} 个会话、{images} 张图片（约 {size}）',
      'cleanup.none': '没有可清理的图片。',
      'cleanup.warning': '清理后，已归档会话即使恢复，这些图片也无法显示；操作不可撤销。',
      'cleanup.skippedActive': '{count} 个仍在打开的归档会话已跳过。',
      'cleanup.confirm': '确认清理',
      'cleanup.cancel': '取消',
      'cleanup.close': '关闭',
      'cleanup.loading': '正在统计…',
      'cleanup.running': '正在清理…',
      'cleanup.failed': '清理失败，请稍后重试。',
      'cleanup.retry': '重试',
      'cleanup.refresh': '重新统计',
      'cleanup.busy': '另一个清理任务正在运行，请稍后重试。',
      'cleanup.hostMissing': '清理服务未加载。请完整退出并重启 DSH（仅刷新页面不会加载 Host 清理路由），然后重试。',
      'cleanup.hostUnavailable': 'Host 清理服务暂不可用。请确认 DSH 已完整重启，并查看 Host 日志。',
      'cleanup.notMounted': 'Host 清理服务未初始化。请查看 Host 日志，确认 dsh-session-images 的 Host 插件已加载。',
      'cleanup.failedDetail': '清理失败：{detail}',
      'cleanup.storedUnreadable': '有 Session 日志无法读取，清理已暂停以保护附件。请查看 Host 日志。',
      'cleanup.serviceUnavailable': '清理服务不可用。',
      'cleanup.done': '清理完成',
      'cleanup.removed': '已清理 {sessions} 个会话、{images} 张图片；删除 {attachments} 个附件、{previews} 个预览。',
      'cleanup.failedCount': '{count} 项未能清理，已保留索引以便重试。',
      'cleanup.archiveUnavailable': '归档服务不可用，无法统计归档会话。',
      'cleanup.shared': '与保留会话共享的附件不会删除。',
      'source.shown': '模型展示',
      'source.read': '模型读取',
      'source.tool': '工具图片',
      'source.user': '你发送的',
      'source.assistant': '助手图片',
      'turn.label': '第 {turn} 轮',
      'image.loading': '图片加载中…',
      'image.failed': '图片加载失败',
      'image.retry': '重试',
      'image.alt': '会话图片',
      'lightbox.close': '关闭',
      'lightbox.prev': '上一张',
      'lightbox.next': '下一张',
      'lightbox.zoomIn': '放大',
      'lightbox.zoomOut': '缩小',
      'lightbox.reset': '重置缩放',
      'lightbox.download': '下载',
      'lightbox.copy': '复制',
      'lightbox.copying': '复制中…',
      'lightbox.copied': '已复制',
      'lightbox.copyLink': '已复制地址',
      'lightbox.copyFailed': '复制失败',
      'tool.running': '正在展示图片…',
      'tool.title': '展示图片',
      'tool.failed': '图片展示失败',
      'tool.fallback': '图片已展示，但这条记录没有可读取的图片引用。',
      'tool.open': '查看原图',
      'time.today': '今天',
      'notes.title': '图片备注',
      'notes.add': '添加备注',
      'notes.edit': '编辑备注',
      'notes.empty': '还没有备注',
      'notes.placeholder': '写下这张图片的说明、问题或待办…',
      'notes.save': '保存',
      'notes.cancel': '取消',
      'notes.delete': '删除',
      'notes.confirmDelete': '确认删除',
      'notes.saving': '保存中…',
      'notes.error': '备注保存失败',
      'notes.sendError': '发送给模型失败',
      'notes.loadError': '备注加载失败',
      'notes.loading': '备注加载中…',
      'notes.serviceUnavailable': '备注服务不可用',
      'notes.send': '保存并发送给模型',
      'notes.sendPrefix': '图片备注（{path}）：',
      'notes.sent': '已发送给模型',
      'notes.count': '{count} 条备注',
      'notes.maxLength': '{count}/4000',
      'compare.action': '对比',
      'compare.cancel': '退出对比',
      'compare.hint': '选择 2–4 张图片进行对比',
      'compare.selected': '已选 {count} / 4',
      'compare.open': '开始对比',
      'compare.title': '图片对比',
      'compare.side': '并排',
      'compare.slider': '滑动',
      'compare.close': '关闭对比',
      'compare.min': '至少选择 2 张图片',
      'compare.max': '最多选择 4 张图片',
      'compare.dragHint': '拖动滑块查看前后差异',
      'compare.differentSize': '两张图片尺寸不同，滑动对比可能不对齐',
      'compare.note': '备注',
      'compare.noNote': '无备注',
      'tail.title': '本轮展示的图片',
      'tail.count': '{count} 张',
      'tail.hint': '点击查看大图',
      'card.select': '选择图片',
      'card.unselect': '取消选择图片',
      'card.selected': '已选择',
    }

    const en = {
      'view.label': 'Images',
      'view.title': 'Session images',
      'view.subtitle': 'Images in this Session. Compaction keeps user uploads and show_image results; read images and rewound history follow the current context. Click to view full size.',
      'view.emptyTitle': 'No images yet',
      'view.emptyBody': 'Ask the model to take a screenshot and call show_image; the image will appear here.',
      'view.emptyTip': 'For example: “Start the app and show me a screenshot of the home page.”',
      'view.count': '{count} images',
      'view.loadEarlier': 'Load earlier images',
      'view.loading': 'Loading…',
      'view.latest': 'Jump to latest',
      'cleanup.action': 'Clean up archived/deleted images…',
      'cleanup.nav': 'Session image management',
      'cleanup.settingsTitle': 'Session image management',
      'cleanup.settingsBody': 'Manage images saved by this plugin. Images from archived or deleted Sessions can be counted and cleaned up here.',
      'cleanup.title': 'Clean up archived/deleted Session images',
      'cleanup.description': 'Only images saved by this plugin with show_image and belonging to archived or deleted Sessions are removed. The two groups are cleaned separately, and you can select specific Sessions. Attachments still used by another Session are kept.',
      'cleanup.legacyNote': 'Sessions deleted before the image index existed cannot be identified and are not counted.',
      'cleanup.archived': 'Archived Sessions',
      'cleanup.deleted': 'Deleted Sessions',
      'cleanup.groupHint': 'Clean a whole group, or select specific Sessions below.',
      'cleanup.selectAll': 'Select all',
      'cleanup.clearSelection': 'Clear selection',
      'cleanup.selected': '{sessions} Sessions selected · {images} images (about {size})',
      'cleanup.cleanArchived': 'Clean archived…',
      'cleanup.cleanDeleted': 'Clean deleted…',
      'cleanup.cleanSelected': 'Clean selected…',
      'cleanup.confirmBody': 'This will clean {images} images from {sessions} Sessions (about {size}). This cannot be undone.',
      'cleanup.confirmSelected': 'Confirm cleanup',
      'cleanup.sessionFallback': 'Untitled Session',
      'cleanup.groupEmpty': 'No Sessions to clean.',
      'cleanup.selectSession': 'Select Session {id}',
      'cleanup.noSelection': 'Select specific Sessions, or clean a whole group above.',
      'cleanup.sessions': '{count} Sessions',
      'cleanup.images': '{count} images',
      'cleanup.bytes': 'about {size}',
      'cleanup.total': '{sessions} Sessions, {images} images (about {size})',
      'cleanup.none': 'There are no images to clean up.',
      'cleanup.warning': 'After cleanup, images will not return even if an archived Session is restored. This cannot be undone.',
      'cleanup.skippedActive': '{count} archived Sessions are still open and were skipped.',
      'cleanup.confirm': 'Clean up',
      'cleanup.cancel': 'Cancel',
      'cleanup.close': 'Close',
      'cleanup.loading': 'Counting…',
      'cleanup.running': 'Cleaning up…',
      'cleanup.failed': 'Cleanup failed. Try again later.',
      'cleanup.retry': 'Retry',
      'cleanup.refresh': 'Refresh counts',
      'cleanup.busy': 'Another cleanup is already running. Try again shortly.',
      'cleanup.hostMissing': 'The cleanup service is not loaded. Fully quit and restart DSH (a page refresh does not load Host routes), then retry.',
      'cleanup.hostUnavailable': 'The Host cleanup service is temporarily unavailable. Make sure DSH was fully restarted and check the Host log.',
      'cleanup.notMounted': 'The Host cleanup service was not initialized. Check the Host log and confirm the dsh-session-images Host plugin is loaded.',
      'cleanup.failedDetail': 'Cleanup failed: {detail}',
      'cleanup.storedUnreadable': 'A Session log could not be read, so cleanup is paused to protect attachments. Check the Host log.',
      'cleanup.serviceUnavailable': 'Cleanup service is unavailable.',
      'cleanup.done': 'Cleanup complete',
      'cleanup.removed': 'Cleaned {sessions} Sessions and {images} images; removed {attachments} attachments and {previews} previews.',
      'cleanup.failedCount': '{count} items could not be cleaned up; their index was kept for a retry.',
      'cleanup.archiveUnavailable': 'The archive service is unavailable; archived Sessions cannot be counted.',
      'cleanup.shared': 'Attachments shared with retained Sessions are kept.',
      'source.shown': 'Shown by model',
      'source.read': 'Read by model',
      'source.tool': 'Tool image',
      'source.user': 'Sent by you',
      'source.assistant': 'Assistant image',
      'turn.label': 'Turn {turn}',
      'image.loading': 'Loading image…',
      'image.failed': 'Could not load image',
      'image.retry': 'Retry',
      'image.alt': 'Session image',
      'lightbox.close': 'Close',
      'lightbox.prev': 'Previous',
      'lightbox.next': 'Next',
      'lightbox.zoomIn': 'Zoom in',
      'lightbox.zoomOut': 'Zoom out',
      'lightbox.reset': 'Reset zoom',
      'lightbox.download': 'Download',
      'lightbox.copy': 'Copy',
      'lightbox.copying': 'Copying…',
      'lightbox.copied': 'Copied',
      'lightbox.copyLink': 'Address copied',
      'lightbox.copyFailed': 'Copy failed',
      'tool.running': 'Showing image…',
      'tool.title': 'Show image',
      'tool.failed': 'Could not show image',
      'tool.fallback': 'The image was shown, but this record has no readable image reference.',
      'tool.open': 'View original',
      'time.today': 'Today',
      'notes.title': 'Image note',
      'notes.add': 'Add note',
      'notes.edit': 'Edit note',
      'notes.empty': 'No note yet',
      'notes.placeholder': 'Describe this image, a problem, or a follow-up…',
      'notes.save': 'Save',
      'notes.cancel': 'Cancel',
      'notes.delete': 'Delete',
      'notes.confirmDelete': 'Confirm delete',
      'notes.saving': 'Saving…',
      'notes.error': 'Could not save note',
      'notes.sendError': 'Could not send to model',
      'notes.loadError': 'Could not load notes',
      'notes.loading': 'Loading notes…',
      'notes.serviceUnavailable': 'Notes service is unavailable',
      'notes.send': 'Save and send to model',
      'notes.sendPrefix': 'Note on image ({path}):',
      'notes.sent': 'Sent to model',
      'notes.count': '{count} notes',
      'notes.maxLength': '{count}/4000',
      'compare.action': 'Compare',
      'compare.cancel': 'Exit compare',
      'compare.hint': 'Select 2–4 images to compare',
      'compare.selected': '{count} / 4 selected',
      'compare.open': 'Compare',
      'compare.title': 'Image comparison',
      'compare.side': 'Side by side',
      'compare.slider': 'Slider',
      'compare.close': 'Close comparison',
      'compare.min': 'Select at least 2 images',
      'compare.max': 'Select at most 4 images',
      'compare.dragHint': 'Drag the slider to compare',
      'compare.differentSize': 'The two images have different dimensions; the slider may not align them exactly',
      'compare.note': 'Note',
      'compare.noNote': 'No note',
      'tail.title': 'Images shown',
      'tail.count': '{count} images',
      'tail.hint': 'Click to view full size',
      'card.select': 'Select image',
      'card.unselect': 'Deselect image',
      'card.selected': 'Selected',
    }

    // ── pure model ──────────────────────────────────────────────────────────

    function isRecord(value) {
      return value !== null && typeof value === 'object' && !Array.isArray(value)
    }

    function positiveInteger(value) {
      return typeof value === 'number' && Number.isInteger(value) && value > 0
    }

    function normalizeAttachment(raw) {
      if (!isRecord(raw)) return null
      const { attachmentId, mediaType, bytes, width, height, name, originalDimensions } = raw
      if (typeof attachmentId !== 'string' || attachmentId === '') return null
      if (typeof mediaType !== 'string' || !MEDIA_TYPES.has(mediaType)) return null
      if (!positiveInteger(bytes) || !positiveInteger(width) || !positiveInteger(height)) return null
      if (name !== undefined && typeof name !== 'string') return null
      let dimensions
      if (originalDimensions !== undefined) {
        if (!isRecord(originalDimensions)) return null
        const { width: originalWidth, height: originalHeight } = originalDimensions
        if (!positiveInteger(originalWidth) || !positiveInteger(originalHeight)) return null
        dimensions = { width: originalWidth, height: originalHeight }
      }
      return {
        attachmentId,
        mediaType,
        bytes,
        width,
        height,
        ...(name === undefined ? {} : { name }),
        ...(dimensions === undefined ? {} : { originalDimensions: dimensions }),
      }
    }

    function parseShowMeta(raw) {
      let meta = raw
      if (typeof meta === 'string') {
        try {
          meta = JSON.parse(meta)
        } catch {
          return null
        }
      }
      if (!isRecord(meta)) return null
      if (meta.kind !== META_KIND || meta.version !== META_VERSION) return null
      const attachment = normalizeAttachment(meta.attachment)
      if (attachment === null) return null
      const path = typeof meta.path === 'string' ? meta.path : ''
      const caption = typeof meta.caption === 'string' && meta.caption.trim() !== '' ? meta.caption.trim() : undefined
      const title = typeof meta.title === 'string' && meta.title.trim() !== '' ? meta.title.trim() : undefined
      const placement = meta.placement === 'inline' ? 'inline' : meta.placement === 'card' ? 'card' : undefined
      return { attachment, path, caption, title, ...(placement === undefined ? {} : { placement }) }
    }

    function imagesInContent(content, seq, time, prefix, source, toolName, path, turn) {
      const out = []
      if (!Array.isArray(content)) return out
      let index = 0
      for (const block of content) {
        if (!isRecord(block) || block.type !== 'image') continue
        const attachment = normalizeAttachment(block.attachment)
        if (attachment === null) continue
        out.push({
          key: `${prefix}${seq}:${index}`,
          seq,
          index,
          time,
          source,
          toolName,
          path,
          attachment,
          ...(typeof turn === 'number' ? { turn } : {}),
        })
        index += 1
      }
      return out
    }

    /**
     * Whether one event is a compaction checkpoint replacement. The checkpoint
     * user message carries the backend-independent marker, so it can be
     * distinguished from a rewind/other surface replacement.
     * @param {object} event - Session event.
     * @returns {boolean} whether this is a compact checkpoint.
     */
    function isCompactCheckpoint(event) {
      if (!isRecord(event) || !isRecord(event.data)) return false
      return isRecord(event.data.source) && event.data.source.kind === 'compact-checkpoint'
    }

    // The Images view and the Chat cards both need the shadow projection of
    // one immutable event window. Build it once per snapshot.
    const shadowStateCache = new WeakMap()

    /**
     * Classify shadowed event seqs by cause.
     *
     * - `shadowed`: every seq no longer on the current surface.
     * - `preserved`: user-sent and `show_image` events removed by a live
     *   compaction checkpoint (including nested compactions). The compact
     *   exception applies to these images only.
     * - `generalShadowed`: seqs removed by a non-compaction surface
     *   replacement (rewind, edited tool result, system prompt rewrite). No
     *   image survives this automatically.
     *
     * A checkpoint is live when no later replacement shadows it. Compaction of
     * an earlier checkpoint is represented by a newer checkpoint whose
     * `sourceEventSeqs` cite it, so the preservation set is a closure from
     * live checkpoints through nested ones.
     * @param {readonly object[]} entries - loaded Session event window.
     * @returns {{ shadowed: Set<number>, preserved: Set<number>, generalShadowed: Set<number> }} shadow state.
     */
    function collectImageShadowState(entries) {
      if (!Array.isArray(entries)) {
        return { shadowed: new Set(), preserved: new Set(), generalShadowed: new Set() }
      }
      const cached = shadowStateCache.get(entries)
      if (cached !== undefined) return cached
      const shadowed = new Set()
      const pruneShadowed = new Set()
      const replacements = []
      for (const entry of entries) {
        if (!isRecord(entry) || entry.type !== 'event' || !isRecord(entry.event)) continue
        const event = entry.event
        const data = event.data
        if (isRecord(data) && Array.isArray(data.shadowedSeqs)) {
          for (const seq of data.shadowedSeqs) {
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
        if (!isCompactCheckpoint(replacement.event)) continue
        const checkpoint = { seq: replacement.seq, shadowed: new Set(replacement.sources) }
        checkpoints.push(checkpoint)
        checkpointBySeq.set(checkpoint.seq, checkpoint)
      }
      const generalShadowed = new Set()
      for (const replacement of replacements) {
        if (isCompactCheckpoint(replacement.event)) continue
        // The tool-result pruner rewrites a result to a smaller copy that still
        // carries its image blocks. That is compaction bookkeeping, not a
        // rewind; the live replacement keeps the visible image.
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
      const state = { shadowed, preserved, generalShadowed }
      shadowStateCache.set(entries, state)
      return state
    }

    /**
     * Seqs no longer on the model surface after compaction/prune/rewind.
     * Chat cards use the complete projection to avoid drawing a second copy of
     * a replaced image.
     * @param {readonly object[]} entries - loaded Session event window.
     * @returns {Set<number>} shadowed event seqs.
     */
    function collectShadowedSeqs(entries) {
      return collectImageShadowState(entries).shadowed
    }

    /**
     * Fold the loaded Session window into image records.
     *
     * The Images view follows the context lifecycle, with one compact
     * exception: user-sent images and `show_image` results from a live
     * compaction span stay in the gallery. `read_image`/tool images from that
     * span disappear, and every image shadowed by rewind/other replacement
     * disappears. Chat cards use {@link collectShownImagesForTurn}, which
     * applies the complete shadow filter without the compact exception.
     * @param {readonly object[]} entries - Session event window entries.
     * @returns {object[]} images in log order.
     */
    function collectImages(entries) {
      if (!Array.isArray(entries)) return []
      const calls = new Map()
      const images = []
      const shadowState = collectImageShadowState(entries)
      // Turn numbers live on native turn/tool/assistant events, but not on
      // user messages. Collect every turn-bearing event as an anchor, then
      // resolve an event to the closest preceding turn. A user message that
      // starts the window's first Turn (before any anchor) falls forward to
      // that Turn; otherwise its Turn would be lost when older history is
      // paged in.
      const turnAnchors = []
      for (const entry of entries) {
        if (!isRecord(entry) || entry.type !== 'event' || !isRecord(entry.event)) continue
        const event = entry.event
        if (isRecord(event.data) && typeof event.data.turn === 'number') {
          turnAnchors.push({ seq: typeof event.seq === 'number' ? event.seq : 0, turn: event.data.turn })
        }
      }
      turnAnchors.sort((left, right) => left.seq - right.seq)
      const turnForSeq = (seq) => {
        let low = 0
        let high = turnAnchors.length - 1
        let found
        while (low <= high) {
          const mid = (low + high) >> 1
          if (turnAnchors[mid].seq <= seq) {
            found = turnAnchors[mid]
            low = mid + 1
          } else {
            high = mid - 1
          }
        }
        return found === undefined ? turnAnchors[0]?.turn : found.turn
      }
      for (const entry of entries) {
        if (!isRecord(entry) || entry.type !== 'event' || !isRecord(entry.event)) continue
        const event = entry.event
        const data = event.data
        const seq = typeof event.seq === 'number' ? event.seq : 0
        const visibility = shadowState.generalShadowed.has(seq)
          ? 'hidden'
          : !shadowState.shadowed.has(seq)
            ? 'live'
            : shadowState.preserved.has(seq) ? 'preserved' : 'hidden'
        if (visibility === 'hidden') continue
        const time = typeof event.time === 'number' ? event.time : 0
        const eventTurn = isRecord(data) && typeof data.turn === 'number' ? data.turn : turnForSeq(seq)
        switch (event.type) {
          case 'tool/call': {
            if (isRecord(data) && typeof data.callId === 'string' && typeof data.name === 'string') {
              calls.set(data.callId, data.name)
            }
            break
          }
          case 'tool/result': {
            if (!isRecord(data) || !isRecord(data.message)) break
            const shown = parseShowMeta(data.meta)
            if (shown !== null) {
              images.push({
                key: `s${seq}`,
                seq,
                index: 0,
                time,
                source: 'shown',
                toolName: 'show_image',
                path: shown.path,
                caption: shown.caption,
                title: shown.title,
                attachment: shown.attachment,
                ...(typeof eventTurn === 'number' ? { turn: eventTurn } : {}),
              })
              break
            }
            // A compact exception keeps show_image results, not images the
            // model merely read through a tool.
            if (visibility === 'preserved') break
            const callId = data.message.toolCallId
            const toolName = typeof callId === 'string' ? calls.get(callId) : undefined
            const path = isRecord(data.meta) && typeof data.meta.path === 'string' ? data.meta.path : undefined
            images.push(...imagesInContent(
              data.message.content, seq, time, 't', 'tool', toolName, path, eventTurn,
            ))
            break
          }
          case 'tool/ptc-dispatch': {
            if (!isRecord(data)) break
            if (typeof data.name === 'string' && typeof data.subCallId === 'string') {
              calls.set(data.subCallId, data.name)
            }
            const shown = parseShowMeta(data.meta)
            if (shown !== null) {
              images.push({
                key: `p${seq}`,
                seq,
                index: 0,
                time,
                source: 'shown',
                toolName: 'show_image',
                path: shown.path,
                caption: shown.caption,
                title: shown.title,
                attachment: shown.attachment,
                ...(typeof eventTurn === 'number' ? { turn: eventTurn } : {}),
              })
              break
            }
            if (visibility === 'preserved') break
            const path = isRecord(data.meta) && typeof data.meta.path === 'string' ? data.meta.path : undefined
            images.push(...imagesInContent(
              data.content, seq, time, 'p', 'tool', typeof data.name === 'string' ? data.name : undefined, path, eventTurn,
            ))
            break
          }
          case 'user/message': {
            if (!isRecord(data)) break
            const source = isRecord(data.source) ? data.source.kind : undefined
            if (source !== 'user') break
            images.push(...imagesInContent(data.content, seq, time, 'u', 'user', undefined, undefined, eventTurn))
            break
          }
          case 'assistant/message': {
            if (!isRecord(data) || !isRecord(data.message)) break
            // Assistant-produced images are ordinary context images; the
            // compact exception covers only user uploads and show_image.
            if (visibility === 'preserved') break
            images.push(...imagesInContent(data.message.content, seq, time, 'a', 'assistant', undefined, undefined, eventTurn))
            break
          }
          default:
            break
        }
      }
      images.sort((left, right) => left.seq - right.seq || left.index - right.index)
      return images
    }

    // Every show_image Chat node renders one Turn and subscribes to the same
    // Session window. Rebuilding the Turn index inside every node made a
    // conversation with many images O(n²) per snapshot update. Cache one
    // index per immutable entries array and let each node do an O(1) lookup.
    const shownByTurnCache = new WeakMap()

    function shownImagesByTurn(entries) {
      const cached = shownByTurnCache.get(entries)
      if (cached !== undefined) return cached
      const byTurn = new Map()
      const shadowed = collectShadowedSeqs(entries)
      let currentTurn
      for (const entry of entries) {
        if (!isRecord(entry) || entry.type !== 'event' || !isRecord(entry.event)) continue
        const event = entry.event
        const data = event.data
        if (event.type === 'turn/start' && isRecord(data) && typeof data.turn === 'number') {
          currentTurn = data.turn
          continue
        }
        if (event.type !== 'tool/result' && event.type !== 'tool/ptc-dispatch') continue
        if (!isRecord(data)) continue
        const eventTurn = typeof data.turn === 'number' ? data.turn : currentTurn
        if (typeof eventTurn !== 'number') continue
        const shown = parseShowMeta(data.meta)
        if (shown === null || shown.placement === 'inline') continue
        const seq = typeof event.seq === 'number' ? event.seq : 0
        if (shadowed.has(seq)) continue
        let images = byTurn.get(eventTurn)
        if (images === undefined) {
          images = []
          byTurn.set(eventTurn, images)
        }
        images.push({
          key: `tail:${seq}`,
          seq,
          index: 0,
          time: typeof event.time === 'number' ? event.time : 0,
          source: 'shown',
          toolName: 'show_image',
          path: shown.path,
          caption: shown.caption,
          title: shown.title,
          attachment: shown.attachment,
          turn: eventTurn,
        })
      }
      shownByTurnCache.set(entries, byTurn)
      return byTurn
    }

    /**
     * Collect the explicitly shown images belonging to one completed Turn.
     * Native `tool/result` events carry `turn`; nested PTC dispatch events do
     * not, so the latest `turn/start` in the loaded window supplies their turn.
     * The index is shared across every Chat node for the same snapshot.
     * @param {readonly object[]} entries - loaded Session event window.
     * @param {number} turnNumber - Turn to collect.
     * @returns {object[]} shown images in log order.
     */
    function collectShownImagesForTurn(entries, turnNumber) {
      if (!Array.isArray(entries) || typeof turnNumber !== 'number') return []
      return shownImagesByTurn(entries).get(turnNumber) ?? []
    }

    /** Key of the inline Chat image node drawn at the show_image result. */
    const SHOW_IMAGE_NODE_KIND = 'session-image'

    /**
     * Read one show_image result into the payload of an inline Chat node.
     * @param {object} event - Session event candidate.
     * @returns {object | null} inline image payload, otherwise null.
     */
    function showImageNodeData(event) {
      if (!isRecord(event)) return null
      if (event.type !== 'tool/result' && event.type !== 'tool/ptc-dispatch') return null
      if (!isRecord(event.data)) return null
      const shown = parseShowMeta(event.data.meta)
      if (shown === null) return null
      // Inline placement means the model owns the Markdown position; do not add
      // a second automatic row at the tool result.
      if (shown.placement === 'inline') return null
      return {
        path: shown.path,
        attachment: shown.attachment,
        ...(shown.caption === undefined ? {} : { caption: shown.caption }),
        ...(shown.title === undefined ? {} : { title: shown.title }),
        seq: typeof event.seq === 'number' ? event.seq : 0,
        time: typeof event.time === 'number' ? event.time : 0,
        ...(isRecord(event.data) && typeof event.data.turn === 'number' ? { turn: event.data.turn } : {}),
        source: 'shown',
        toolName: 'show_image',
      }
    }

    /**
     * Conversation Definition that places one visible image row in the main
     * Chat flow at the show_image result. `groupTree: 'turn'` keeps it outside
     * the foldable tool-process group, before the final Assistant answer.
     * @returns {object} Conversation Node Definition.
     */
    function createShowImageNodeDefinition() {
      return {
        kind: SHOW_IMAGE_NODE_KIND,
        target: 'chat',
        match(event) {
          const data = showImageNodeData(event)
          return data === null ? null : { id: `show-image:${data.seq}`, role: 'start' }
        },
        start(_context, match) {
          const data = showImageNodeData(match.event)
          if (data === null) throw new Error('show_image node requires image metadata')
          return data
        },
        update(context) {
          return context.state
        },
        buildViewNode(context) {
          const start = context.start ?? context.matches[0]
          if (start === undefined || context.state === undefined) return null
          let data = context.state
          if (typeof data.turn !== 'number') {
            const location = start.location
            if (location.kind === 'step') data = { ...data, turn: location.turn.turn }
            else if (location.kind === 'turn') data = { ...data, turn: location.turn.turn }
          }
          return {
            key: context.key,
            kind: SHOW_IMAGE_NODE_KIND,
            id: context.id,
            target: 'chat',
            anchorSeq: start.event.seq,
            location: start.location,
            visibility: 'visible',
            groupTree: 'turn',
            data,
          }
        },
      }
    }

    function basename(path) {
      if (typeof path !== 'string' || path === '') return ''
      const parts = path.split(/[\\/]/u)
      return parts[parts.length - 1] ?? ''
    }

    function shortPath(path) {
      if (typeof path !== 'string') return ''
      const base = basename(path)
      if (base === '') return path
      const parent = path.slice(0, Math.max(0, path.length - base.length - 1))
      const tail = parent.split(/[\\/]/u).filter(Boolean).slice(-1)[0]
      return tail === undefined ? base : `${tail}/${base}`
    }

    function formatDimensions(width, height) {
      return `${width}×${height}`
    }

    function formatTime(time) {
      if (typeof time !== 'number' || !Number.isFinite(time) || time <= 0) return ''
      const date = new Date(time)
      const now = new Date()
      const sameDay = date.getFullYear() === now.getFullYear()
        && date.getMonth() === now.getMonth()
        && date.getDate() === now.getDate()
      try {
        return sameDay
          ? date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
          : date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
      } catch {
        return date.toISOString()
      }
    }

    const NOTES_PATH = '/api/session-images/notes'
    const CLEANUP_PATH = '/api/session-images/cleanup'
    const MAX_NOTE_LENGTH = 4000

    function formatBytes(bytes) {
      if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return '0 B'
      const units = ['B', 'KB', 'MB', 'GB', 'TB']
      let value = bytes
      let unit = 0
      while (value >= 1024 && unit < units.length - 1) {
        value /= 1024
        unit += 1
      }
      const digits = value >= 10 || unit === 0 ? 0 : 1
      return `${value.toFixed(digits)} ${units[unit]}`
    }

    function emptyNotes() {
      return Object.create(null)
    }

    function normalizeNotes(raw) {
      const notes = emptyNotes()
      if (!isRecord(raw)) return notes
      for (const [attachmentId, value] of Object.entries(raw)) {
        if (typeof attachmentId !== 'string' || attachmentId === '') continue
        if (!isRecord(value) || typeof value.text !== 'string') continue
        const text = value.text.trim()
        if (text === '' || text.length > MAX_NOTE_LENGTH) continue
        const updatedAt = typeof value.updatedAt === 'number' && Number.isFinite(value.updatedAt) ? value.updatedAt : 0
        notes[attachmentId] = { text, updatedAt }
      }
      return notes
    }

    function copyNotes(notes) {
      return Object.assign(emptyNotes(), notes)
    }

    function noteFor(notes, attachmentId) {
      return Object.prototype.hasOwnProperty.call(notes, attachmentId) ? notes[attachmentId] : null
    }

    // A conversation can mount many show_image Chat nodes at once. Each node
    // needs the same Session notes, so dedupe the request and keep a small
    // bounded cache instead of firing one GET /notes per image node.
    const NOTES_CACHE_LIMIT = 8
    const NOTES_CACHE_TTL = 15_000
    const notesCache = new Map()
    const notesRequests = new Map()

    function rememberNotes(sessionId, notes) {
      notesCache.delete(sessionId)
      notesCache.set(sessionId, { notes: copyNotes(notes), at: Date.now() })
      while (notesCache.size > NOTES_CACHE_LIMIT) {
        notesCache.delete(notesCache.keys().next().value)
      }
    }

    function updateCachedNote(sessionId, attachmentId, note) {
      const cached = notesCache.get(sessionId)
      if (cached === undefined) return
      const next = copyNotes(cached.notes)
      if (note === null) delete next[attachmentId]
      else next[attachmentId] = note
      rememberNotes(sessionId, next)
    }

    async function fetchNotes(sessionId) {
      const cached = notesCache.get(sessionId)
      if (cached !== undefined && Date.now() - cached.at < NOTES_CACHE_TTL) {
        // Refresh LRU order without extending the freshness window.
        notesCache.delete(sessionId)
        notesCache.set(sessionId, cached)
        return copyNotes(cached.notes)
      }
      if (cached !== undefined) notesCache.delete(sessionId)
      const pending = notesRequests.get(sessionId)
      if (pending !== undefined) return pending.then(copyNotes)
      const request = (async () => {
        const response = await fetch(`${NOTES_PATH}?sessionId=${encodeURIComponent(sessionId)}`, {
          credentials: 'same-origin',
          cache: 'no-store',
        })
        if (!response.ok) throw new Error(`notes request failed (${response.status})`)
        const body = await response.json()
        if (!isRecord(body) || body.ok !== true) throw new Error('notes request failed')
        const notes = normalizeNotes(body.notes)
        rememberNotes(sessionId, notes)
        return notes
      })()
      notesRequests.set(sessionId, request)
      try {
        return copyNotes(await request)
      } finally {
        notesRequests.delete(sessionId)
      }
    }

    function normalizeCleanupCount(value) {
      const sessions = isRecord(value) && typeof value.sessions === 'number' ? value.sessions : 0
      const images = isRecord(value) && typeof value.images === 'number' ? value.images : 0
      const bytes = isRecord(value) && typeof value.bytes === 'number' ? value.bytes : 0
      return { sessions, images, bytes }
    }

    function normalizeCleanupSession(value, kind) {
      if (!isRecord(value) || typeof value.id !== 'string' || value.id === '') return null
      return {
        id: value.id,
        kind,
        images: typeof value.images === 'number' && Number.isFinite(value.images) ? value.images : 0,
        bytes: typeof value.bytes === 'number' && Number.isFinite(value.bytes) ? value.bytes : 0,
        cwd: typeof value.cwd === 'string' ? value.cwd : '',
        title: typeof value.title === 'string' ? value.title : '',
        createdAt: typeof value.createdAt === 'number' && Number.isFinite(value.createdAt) ? value.createdAt : 0,
      }
    }

    function normalizeCleanupSessions(value, kind) {
      if (!Array.isArray(value)) return []
      return value.map(session => normalizeCleanupSession(session, kind)).filter(session => session !== null)
    }

    function normalizeCleanupSummary(value) {
      if (!isRecord(value)) throw new Error('cleanup summary is invalid')
      return {
        archived: normalizeCleanupCount(value.archived),
        deleted: normalizeCleanupCount(value.deleted),
        total: normalizeCleanupCount(value.total),
        archivedSessions: normalizeCleanupSessions(value.archivedSessions, 'archived'),
        deletedSessions: normalizeCleanupSessions(value.deletedSessions, 'deleted'),
        skippedActive: typeof value.skippedActive === 'number' ? value.skippedActive : 0,
        archiveRegistryAvailable: value.archiveRegistryAvailable === true,
      }
    }

    async function cleanupHttpError(response) {
      const error = new Error(`cleanup request failed (${response.status})`)
      error.status = response.status
      try {
        const body = await response.clone().json()
        if (isRecord(body) && typeof body.error === 'string') error.code = body.error
        if (isRecord(body) && typeof body.detail === 'string') error.detail = body.detail.slice(0, 500)
      } catch {
        // The status alone is enough for a safe fallback message.
      }
      throw error
    }

    async function fetchCleanupSummary(refresh = false) {
      const response = await fetch(refresh ? `${CLEANUP_PATH}?refresh=1` : CLEANUP_PATH, {
        credentials: 'same-origin',
        cache: 'no-store',
      })
      if (!response.ok) throw await cleanupHttpError(response)
      const body = await response.json()
      if (!isRecord(body) || body.ok !== true) throw new Error('cleanup request failed')
      return normalizeCleanupSummary(body.summary)
    }

    async function runImageCleanup(options = {}) {
      const requestBody = {
        confirm: true,
        ...(Array.isArray(options.groups) ? { groups: options.groups } : {}),
        ...(Array.isArray(options.sessionIds) ? { sessionIds: options.sessionIds } : {}),
      }
      const response = await fetch(CLEANUP_PATH, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(requestBody),
      })
      if (!response.ok) throw await cleanupHttpError(response)
      const body = await response.json()
      if (!isRecord(body) || body.ok !== true) throw new Error('cleanup request failed')
      const summary = normalizeCleanupSummary(body.summary)
      const removed = isRecord(body.removed)
        ? {
          sessions: typeof body.removed.sessions === 'number' ? body.removed.sessions : 0,
          images: typeof body.removed.images === 'number' ? body.removed.images : 0,
          attachments: typeof body.removed.attachments === 'number' ? body.removed.attachments : 0,
          bytes: typeof body.removed.bytes === 'number' ? body.removed.bytes : 0,
          previews: typeof body.removed.previews === 'number' ? body.removed.previews : 0,
          notes: typeof body.removed.notes === 'number' ? body.removed.notes : 0,
          failed: typeof body.removed.failed === 'number' ? body.removed.failed : 0,
        }
        : null
      return { summary, removed }
    }

    async function saveNote(sessionId, attachmentId, text) {
      const response = await fetch(NOTES_PATH, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId, attachmentId, text }),
      })
      if (!response.ok) throw new Error(`notes request failed (${response.status})`)
      const body = await response.json()
      if (!isRecord(body) || body.ok !== true) throw new Error('notes request failed')
      if (body.note === null || body.note === undefined) {
        updateCachedNote(sessionId, attachmentId, null)
        return null
      }
      if (!isRecord(body.note) || typeof body.note.text !== 'string') throw new Error('notes request failed')
      const normalized = body.note.text.trim()
      if (normalized === '') {
        updateCachedNote(sessionId, attachmentId, null)
        return null
      }
      const note = {
        text: normalized,
        updatedAt: typeof body.note.updatedAt === 'number' && Number.isFinite(body.note.updatedAt) ? body.note.updatedAt : 0,
      }
      updateCachedNote(sessionId, attachmentId, note)
      return note
    }

    function noteMessage(image, text, t) {
      const path = image.path || image.attachment.name || ''
      return `${t('notes.sendPrefix', { path })}\n${text.trim()}`
    }

    function sourceLabel(image, t) {
      switch (image.source) {
        case 'shown': return t('source.shown')
        case 'user': return t('source.user')
        case 'assistant': return t('source.assistant')
        case 'tool': return image.toolName === 'read_image' ? t('source.read') : t('source.tool')
        default: return t('source.tool')
      }
    }

    function imageTurnLabel(image, t) {
      const turn = image?.turn
      if (!Number.isInteger(turn) || turn <= 0) return null
      return t('turn.label', { turn })
    }

    function imageAlt(image, t) {
      return image.caption || image.title || image.attachment.name || t('image.alt')
    }

    function imageHeading(image, t) {
      return image.title || image.caption || image.attachment.name || basename(image.path) || t('image.alt')
    }

    /**
     * Width / height of the stored image. Aspect-aware tiles use this to size the
     * media box itself instead of stretching a fixed 16:9-ish frame and leaving
     * pillarboxes around phone screenshots (or letterboxes around panoramas).
     */
    function imageAspectRatio(image) {
      const width = Number(image?.attachment?.width)
      const height = Number(image?.attachment?.height)
      if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null
      return width / height
    }

    function textOfContent(content) {
      if (!Array.isArray(content)) return ''
      return content
        .filter(block => isRecord(block) && block.type === 'text' && typeof block.text === 'string')
        .map(block => block.text)
        .join('\n')
        .trim()
    }

    // ── React hooks and primitives ──────────────────────────────────────────

    /**
     * Observe one element until it first approaches the viewport. Image cards use
     * this before asking the Session attachment cache for bytes: a native lazy
     * `<img>` still needs a URL, and resolving that URL already reads the whole
     * attachment, so offscreen cards must not resolve one.
     */
    // One IntersectionObserver per rootMargin instead of one per image tile.
    // A long Session can mount hundreds of cards; the per-card observer cost
    // was unnecessary and grows with the image count.
    const viewportObservers = new Map()

    function observeInViewport(element, rootMargin, onVisible) {
      let entry = viewportObservers.get(rootMargin)
      if (entry === undefined) {
        const callbacks = new Map()
        const observer = new IntersectionObserver((records) => {
          for (const record of records) {
            if (!record.isIntersecting) continue
            const callback = callbacks.get(record.target)
            if (callback === undefined) continue
            callbacks.delete(record.target)
            observer.unobserve(record.target)
            callback()
          }
        }, { rootMargin })
        entry = { callbacks, observer }
        viewportObservers.set(rootMargin, entry)
      }
      entry.callbacks.set(element, onVisible)
      entry.observer.observe(element)
      return () => {
        const current = viewportObservers.get(rootMargin)
        if (current === undefined) return
        current.callbacks.delete(element)
        current.observer.unobserve(element)
        if (current.callbacks.size === 0) {
          current.observer.disconnect()
          viewportObservers.delete(rootMargin)
        }
      }
    }

    function useInViewport(ref, rootMargin = '600px 0px') {
      const [visible, setVisible] = useState(false)
      useEffect(() => {
        if (visible) return undefined
        if (typeof IntersectionObserver === 'undefined') {
          setVisible(true)
          return undefined
        }
        const element = ref.current
        if (element === null) return undefined
        return observeInViewport(element, rootMargin, () => setVisible(true))
      }, [ref, rootMargin, visible])
      return visible
    }

    function useImageUrl(loadImage, attachment, enabled = true) {
      const peek = useCallback(() => (
        attachment === undefined || typeof loadImage.peek !== 'function'
          ? undefined
          : loadImage.peek(attachment)
      ), [loadImage, attachment])
      const initial = enabled ? peek() : undefined
      const [src, setSrc] = useState(initial ?? null)
      const [status, setStatus] = useState(!enabled ? 'idle' : initial === undefined ? 'loading' : 'ready')
      const [attempt, setAttempt] = useState(0)
      useEffect(() => {
        if (attachment === undefined) {
          setStatus('loading')
          return
        }
        if (!enabled) {
          setStatus('idle')
          return
        }
        let live = true
        const cached = peek()
        if (cached !== undefined) {
          setSrc(cached)
          setStatus('ready')
          return () => { live = false }
        }
        setStatus('loading')
        Promise.resolve()
          .then(() => loadImage(attachment))
          .then((url) => {
            if (!live) return
            setSrc(url)
            setStatus('ready')
          })
          .catch(() => {
            if (live) setStatus('error')
          })
        return () => { live = false }
      }, [loadImage, attachment, peek, attempt, enabled])
      const retry = useCallback(() => {
        if (attachment === undefined) return
        setSrc(null)
        setStatus('loading')
        setAttempt(value => value + 1)
      }, [attachment])
      return { src, status, retry }
    }

    function LoadingBlock({ label }) {
      return h('span', { className: 'dssi-loading', role: 'status' }, h('span', { className: 'dssi-spinner', 'aria-hidden': 'true' }), label)
    }

    function ImageSurface({ image, loadImage, t, className, onOpen, compact = false, enabled = true }) {
      const { src, status, retry } = useImageUrl(loadImage, image.attachment, enabled)
      const alt = imageAlt(image, t)
      if (status === 'error') {
        return h('span', { className: `dssi-image-error ${className ?? ''}`.trim() },
          h('span', null, t('image.failed')),
          h('button', {
            type: 'button',
            className: 'dssi-link-button',
            onClick: (event) => {
              event.stopPropagation()
              retry()
            },
          }, t('image.retry')),
        )
      }
      if (src === null) {
        return h('span', { className: `dssi-image-loading ${className ?? ''}`.trim(), 'aria-label': t('image.loading') },
          h('span', { className: 'dssi-spinner', 'aria-hidden': 'true' }))
      }
      return h('img', {
        className,
        src,
        alt,
        loading: compact ? 'lazy' : 'eager',
        decoding: 'async',
        draggable: false,
        onClick: onOpen,
      })
    }

    function copyUnsupported(message) {
      const error = new Error(message)
      error.code = COPY_UNSUPPORTED
      return error
    }

    async function drawImageToPng(source, width, height, runtime) {
      if (runtime.document === undefined) throw copyUnsupported('image conversion is unavailable')
      const canvas = runtime.document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const context = canvas.getContext('2d')
      if (context === null) throw copyUnsupported('2D canvas is unavailable')
      context.drawImage(source, 0, 0, width, height)
      return await new Promise((resolve, reject) => {
        canvas.toBlob((value) => {
          if (value === null) reject(new Error('PNG conversion failed'))
          else resolve(value)
        }, 'image/png')
      })
    }

    async function imageBlobToPng(blob, runtime) {
      if (blob.type === 'image/png') return blob
      if (runtime.createImageBitmap === undefined) {
        throw copyUnsupported('image conversion is unavailable')
      }
      const bitmap = await runtime.createImageBitmap(blob)
      try {
        return await drawImageToPng(bitmap, bitmap.width, bitmap.height, runtime)
      } finally {
        if (typeof bitmap.close === 'function') bitmap.close()
      }
    }

    async function imageElementToPng(image, runtime) {
      if (image === null || typeof image !== 'object') throw new Error('image element is unavailable')
      if (image.complete !== true && typeof image.decode === 'function') await image.decode()
      const width = image.naturalWidth
      const height = image.naturalHeight
      if (!(width > 0) || !(height > 0)) throw new Error('image is not ready')
      return await drawImageToPng(image, width, height, runtime)
    }

    /**
     * Copy one displayed image to the browser clipboard as PNG. Chromium's
     * image clipboard only accepts PNG reliably, so JPEG/WebP/GIF are converted
     * through a canvas first. If the environment has no image clipboard support,
     * fall back to copying the durable file path so the action still has a
     * useful result.
     *
     * @param {string} src - loaded image URL (blob:/data:/http:).
     * @param {string} path - durable or workspace path used for text fallback.
     * @param {object} overrides - test seams for fetch/clipboard/canvas globals.
     * @returns {Promise<'image' | 'text'>} what was copied.
     */
    async function copyImageToClipboard(src, path, overrides = {}) {
      const runtime = {
        fetch: overrides.fetch ?? (typeof fetch === 'function' ? fetch : undefined),
        clipboard: overrides.clipboard ?? (typeof navigator === 'undefined' ? undefined : navigator.clipboard),
        ClipboardItem: overrides.ClipboardItem ?? (typeof ClipboardItem === 'undefined' ? undefined : ClipboardItem),
        createImageBitmap: overrides.createImageBitmap
          ?? (typeof createImageBitmap === 'function' ? createImageBitmap : undefined),
        document: overrides.document ?? (typeof document === 'undefined' ? undefined : document),
      }
      const fallbackText = typeof path === 'string' && path !== '' ? path : src
      try {
        if (runtime.fetch === undefined || runtime.clipboard === undefined
          || typeof runtime.clipboard.write !== 'function' || runtime.ClipboardItem === undefined) {
          throw copyUnsupported('image clipboard is unavailable')
        }
        // Call clipboard.write while the click's transient activation is still
        // current. Reading and converting the image first would consume several
        // async turns and Chromium then rejects with NotAllowedError. ClipboardItem
        // accepts a Promise<Blob>, which DSH's own file-actions plugin also uses.
        //
        // Prefer the already-displayed <img>: drawing it avoids a second fetch
        // (often a blob: URL), which can be blocked by the page CSP. The URL
        // path remains for callers that have no element.
        const png = overrides.image === undefined
          ? (async () => {
            const response = await runtime.fetch(src)
            if (response === null || typeof response !== 'object' || response.ok !== true
              || typeof response.blob !== 'function') {
              throw new Error('image fetch failed')
            }
            const blob = await response.blob()
            return await imageBlobToPng(blob, runtime)
          })()
          : imageElementToPng(overrides.image, runtime)
        await runtime.clipboard.write([new runtime.ClipboardItem({ 'image/png': png })])
        return 'image'
      } catch (error) {
        if (error !== null && typeof error === 'object' && error.code === COPY_UNSUPPORTED
          && runtime.clipboard !== undefined && typeof runtime.clipboard.writeText === 'function'
          && typeof fallbackText === 'string' && fallbackText !== '') {
          await runtime.clipboard.writeText(fallbackText)
          return 'text'
        }
        throw error
      }
    }

    function Lightbox({ images, index, onClose, onIndex, loadImage, t, notes, onEditNote, keysDisabled }) {
      const image = images[index]
      const closeRef = useRef(null)
      const imageRef = useRef(null)
      const { src, status, retry } = useImageUrl(loadImage, image === undefined ? undefined : image.attachment)
      const [zoom, setZoom] = useState(1)
      const [copyState, setCopyState] = useState('idle')
      const copyTimer = useRef(null)

      useEffect(() => {
        setZoom(1)
        setCopyState('idle')
        if (copyTimer.current !== null) {
          clearTimeout(copyTimer.current)
          copyTimer.current = null
        }
      }, [index])

      useEffect(() => () => {
        if (copyTimer.current !== null) clearTimeout(copyTimer.current)
      }, [])

      useEffect(() => {
        if (keysDisabled) return
        const onKeyDown = (event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            onClose()
            return
          }
          if (event.key === 'ArrowLeft' && index > 0) {
            event.preventDefault()
            event.stopPropagation()
            onIndex(index - 1)
            return
          }
          if (event.key === 'ArrowRight' && index < images.length - 1) {
            event.preventDefault()
            event.stopPropagation()
            onIndex(index + 1)
            return
          }
          if (event.key === '+' || event.key === '=') {
            event.preventDefault()
            event.stopPropagation()
            setZoom(value => Math.min(4, Math.round(value * 125) / 100))
            return
          }
          if (event.key === '-') {
            event.preventDefault()
            event.stopPropagation()
            setZoom(value => Math.max(0.25, Math.round(value * 80) / 100))
            return
          }
          if (event.key === '0') {
            event.preventDefault()
            event.stopPropagation()
            setZoom(1)
          }
        }
        window.addEventListener('keydown', onKeyDown)
        return () => window.removeEventListener('keydown', onKeyDown)
      }, [index, images.length, onClose, onIndex, keysDisabled])

      useEffect(() => {
        const previous = document.activeElement
        closeRef.current?.focus()
        const overflow = document.body.style.overflow
        document.body.style.overflow = 'hidden'
        return () => {
          document.body.style.overflow = overflow
          if (previous instanceof HTMLElement) previous.focus()
        }
      }, [])

      if (image === undefined) return null
      const heading = imageHeading(image, t)
      const caption = image.caption !== undefined && image.caption !== heading ? image.caption : undefined
      const downloadName = image.attachment.name ?? basename(image.path) ?? `image-${index + 1}`
      const flashCopyState = (state) => {
        setCopyState(state)
        if (copyTimer.current !== null) clearTimeout(copyTimer.current)
        copyTimer.current = setTimeout(() => {
          copyTimer.current = null
          setCopyState('idle')
        }, COPY_FEEDBACK_MS)
      }
      const copy = async () => {
        if (src === null || copyState === 'copying') return
        setCopyState('copying')
        try {
          const result = imageRef.current === null
            ? await copyImageToClipboard(src, image.path)
            : await copyImageToClipboard(src, image.path, { image: imageRef.current })
          flashCopyState(result === 'text' ? 'link' : 'copied')
        } catch (error) {
          if (typeof console !== 'undefined' && typeof console.warn === 'function') {
            console.warn('dsh-session-images: copy image failed', error)
          }
          flashCopyState('error')
        }
      }
      const copyLabel = copyState === 'copying'
        ? t('lightbox.copying')
        : copyState === 'copied'
          ? t('lightbox.copied')
          : copyState === 'link'
            ? t('lightbox.copyLink')
            : copyState === 'error'
              ? t('lightbox.copyFailed')
              : t('lightbox.copy')
      const copyClass = copyState === 'copied' || copyState === 'link'
        ? ' is-done'
        : copyState === 'error' ? ' is-error' : ''
      const content = h('div', {
        className: 'dssi-lightbox',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': heading,
        onClick: onClose,
      },
      h('button', {
        ref: closeRef,
        type: 'button',
        className: 'dssi-lb-close',
        'aria-label': t('lightbox.close'),
        onClick: onClose,
      }, '×'),
      index > 0 ? h('button', {
        type: 'button',
        className: 'dssi-lb-nav dssi-lb-nav--prev',
        'aria-label': t('lightbox.prev'),
        onClick: (event) => {
          event.stopPropagation()
          onIndex(index - 1)
        },
      }, '‹') : null,
      index < images.length - 1 ? h('button', {
        type: 'button',
        className: 'dssi-lb-nav dssi-lb-nav--next',
        'aria-label': t('lightbox.next'),
        onClick: (event) => {
          event.stopPropagation()
          onIndex(index + 1)
        },
      }, '›') : null,
      h('div', {
        className: 'dssi-lb-content',
        onClick: event => event.stopPropagation(),
      },
      h('div', { className: 'dssi-lb-stage' },
        status === 'ready' && src !== null
          ? h('img', {
            ref: imageRef,
            src,
            alt: heading,
            draggable: false,
            style: { transform: `scale(${zoom})` },
          })
          : status === 'error'
            ? h('div', { className: 'dssi-lb-error' },
              h('div', null, t('image.failed')),
              h('button', { type: 'button', className: 'dssi-lb-button', onClick: retry }, t('image.retry')))
            : h(LoadingBlock, { label: t('image.loading') })),
      h('div', { className: 'dssi-lb-bar' },
        h('div', { className: 'dssi-lb-info' },
          h('div', { className: 'dssi-lb-title' }, heading),
          caption === undefined ? null : h('div', { className: 'dssi-lb-caption' }, caption),
          h('div', { className: 'dssi-lb-meta' },
            h('span', null, `${index + 1} / ${images.length}`),
            h('span', null, formatDimensions(image.attachment.width, image.attachment.height)),
            h('span', null, sourceLabel(image, t)),
            imageTurnLabel(image, t) === null ? null : h('span', null, imageTurnLabel(image, t)),
            image.path === '' ? null : h('span', { className: 'dssi-lb-path', title: image.path }, shortPath(image.path))),
          typeof onEditNote === 'function' ? (() => {
            const note = noteFor(notes ?? emptyNotes(), image.attachment.attachmentId)
            return h('div', { className: 'dssi-lb-note' },
              h('span', { className: 'dssi-lb-note-label' }, t('notes.title')),
              note === null
                ? h('span', { className: 'dssi-lb-note-empty' }, t('notes.empty'))
                : h('span', { className: 'dssi-lb-note-text' }, note.text),
              h('button', {
                type: 'button',
                className: 'dssi-lb-button dssi-lb-note-edit',
                onClick: (event) => {
                  event.stopPropagation()
                  onEditNote(image)
                },
              }, note === null ? t('notes.add') : t('notes.edit')))
          })() : null),
        h('div', { className: 'dssi-lb-tools' },
          h('button', {
            type: 'button',
            className: 'dssi-lb-button',
            'aria-label': t('lightbox.zoomOut'),
            onClick: () => setZoom(value => Math.max(0.25, Math.round(value * 80) / 100)),
          }, '−'),
          h('button', {
            type: 'button',
            className: 'dssi-lb-button dssi-lb-zoom',
            'aria-label': t('lightbox.reset'),
            onClick: () => setZoom(1),
          }, `${Math.round(zoom * 100)}%`),
          h('button', {
            type: 'button',
            className: 'dssi-lb-button',
            'aria-label': t('lightbox.zoomIn'),
            onClick: () => setZoom(value => Math.min(4, Math.round(value * 125) / 100)),
          }, '+'),
          src === null ? null : h('button', {
            type: 'button',
            className: `dssi-lb-button dssi-lb-copy${copyClass}`,
            'aria-label': copyLabel,
            title: copyState === 'error' ? t('lightbox.copyFailed') : t('lightbox.copy'),
            disabled: copyState === 'copying',
            onClick: (event) => {
              event.stopPropagation()
              void copy()
            },
          }, copyLabel),
          src === null ? null : h('a', {
            className: 'dssi-lb-button dssi-lb-download',
            href: src,
            download: downloadName,
            'aria-label': t('lightbox.download'),
            onClick: event => event.stopPropagation(),
          }, t('lightbox.download'))))))

      return ReactDOM.createPortal(content, document.body)
    }

    function NoteEditor({
      image, note, t, serviceAvailable, serviceMessage, canSend, onClose, onSave, onDelete,
    }) {
      const [text, setText] = useState(note === null ? '' : note.text)
      const [dirty, setDirty] = useState(false)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState(null)
      const [confirmDelete, setConfirmDelete] = useState(false)
      const textareaRef = useRef(null)
      const closeRef = useRef(null)
      const heading = imageHeading(image, t)

      useEffect(() => {
        const previous = document.activeElement
        textareaRef.current?.focus()
        const overflow = document.body.style.overflow
        document.body.style.overflow = 'hidden'
        return () => {
          document.body.style.overflow = overflow
          if (previous instanceof HTMLElement) previous.focus()
        }
      }, [])

      useEffect(() => {
        if (!dirty && note !== null) setText(note.text)
      }, [note, dirty])

      const submit = async (send) => {
        if (busy || !serviceAvailable) return
        setBusy(true)
        setError(null)
        try {
          await onSave(text, send)
          onClose()
        } catch (error) {
          setError(error !== null && typeof error === 'object' && error.code === 'SEND_FAILED'
            ? t('notes.sendError')
            : t('notes.error'))
          setBusy(false)
        }
      }

      useEffect(() => {
        const onKeyDown = (event) => {
          if (event.isComposing === true) return
          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            if (!busy) onClose()
            return
          }
          if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
            event.preventDefault()
            event.stopPropagation()
            void submit(false)
          }
        }
        window.addEventListener('keydown', onKeyDown, true)
        return () => window.removeEventListener('keydown', onKeyDown, true)
      })

      const remove = async () => {
        if (busy || !serviceAvailable) return
        if (!confirmDelete) {
          setConfirmDelete(true)
          return
        }
        setBusy(true)
        setError(null)
        try {
          await onDelete()
          onClose()
        } catch {
          setError(t('notes.error'))
          setBusy(false)
        }
      }

      const content = h('div', {
        className: 'dssi-note-modal',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': t('notes.title'),
        onClick: () => { if (!busy) onClose() },
      },
      h('div', { className: 'dssi-note-panel', onClick: event => event.stopPropagation() },
        h('div', { className: 'dssi-note-panel-head' },
          h('div', { className: 'dssi-note-panel-title' }, t('notes.title')),
          h('div', { className: 'dssi-note-panel-subject', title: image.path }, heading)),
        h('button', {
          ref: closeRef,
          type: 'button',
          className: 'dssi-note-close',
          'aria-label': t('lightbox.close'),
          disabled: busy,
          onClick: onClose,
        }, '×'),
        h('textarea', {
          ref: textareaRef,
          className: 'dssi-note-textarea',
          value: text,
          maxLength: MAX_NOTE_LENGTH,
          placeholder: t('notes.placeholder'),
          readOnly: !serviceAvailable,
          spellCheck: false,
          onChange: (event) => {
            setDirty(true)
            setText(event.target.value)
          },
        }),
        h('div', { className: 'dssi-note-status' },
          serviceMessage === null ? null : h('span', { className: 'dssi-note-service' }, serviceMessage),
          h('span', { className: 'dssi-note-count' }, t('notes.maxLength', { count: text.length }))),
        error === null ? null : h('div', { className: 'dssi-note-error' }, error),
        h('div', { className: 'dssi-note-actions' },
          note === null ? null : h('button', {
            type: 'button',
            className: 'dssi-button dssi-button--danger',
            disabled: busy || !serviceAvailable,
            onClick: remove,
          }, confirmDelete ? t('notes.confirmDelete') : t('notes.delete')),
          h('div', { className: 'dssi-note-actions-spacer' }),
          h('button', {
            type: 'button',
            className: 'dssi-button',
            disabled: busy,
            onClick: onClose,
          }, t('notes.cancel')),
          canSend && text.trim() !== '' ? h('button', {
            type: 'button',
            className: 'dssi-button',
            disabled: busy || !serviceAvailable,
            onClick: () => void submit(true),
          }, t('notes.send')) : null,
          h('button', {
            type: 'button',
            className: 'dssi-button dssi-button--primary',
            disabled: busy || !serviceAvailable,
            onClick: () => void submit(false),
          }, busy ? t('notes.saving') : t('notes.save')))))

      return ReactDOM.createPortal(content, document.body)
    }

    function CompareNote({ image, note, t, onEditNote }) {
      return h('div', { className: 'dssi-compare-note' },
        h('div', { className: 'dssi-compare-note-head' },
          h('span', { className: 'dssi-compare-note-label' }, t('compare.note')),
          h('button', {
            type: 'button',
            className: 'dssi-link-button',
            onClick: () => onEditNote(image),
          }, note === null ? t('notes.add') : t('notes.edit'))),
        note === null
          ? h('div', { className: 'dssi-compare-note-empty' }, t('compare.noNote'))
          : h('div', { className: 'dssi-compare-note-text' }, note.text))
    }

    function ComparePanel({ image, note, index, loadImage, t, onEditNote }) {
      const heading = imageHeading(image, t)
      const caption = image.caption !== undefined && image.caption !== heading ? image.caption : undefined
      const { src, status, retry } = useImageUrl(loadImage, image.attachment)
      return h('article', { className: 'dssi-compare-panel' },
        h('div', { className: 'dssi-compare-panel-head' },
          h('span', { className: 'dssi-compare-panel-title', title: image.path },
            h('span', { className: 'dssi-compare-index' }, `${index + 1}`),
            heading),
          h('span', { className: `dssi-badge${image.source === 'shown' ? ' dssi-badge--shown' : ''}` }, sourceLabel(image, t))),
        h('div', { className: 'dssi-compare-panel-media' },
          status === 'ready' && src !== null
            ? h('img', { src, alt: heading, draggable: false, decoding: 'async' })
            : status === 'error'
              ? h('div', { className: 'dssi-compare-error' },
                h('span', null, t('image.failed')),
                h('button', { type: 'button', className: 'dssi-lb-button', onClick: retry }, t('image.retry')))
              : h(LoadingBlock, { label: t('image.loading') })),
        caption === undefined ? null : h('div', { className: 'dssi-compare-caption' }, caption),
        imageTurnLabel(image, t) === null ? null : h('div', { className: 'dssi-compare-turn' }, imageTurnLabel(image, t)),
        h(CompareNote, { image, note, t, onEditNote }))
    }

    function SliderCompare({ first, second, notes, loadImage, t, slider, setSlider, onEditNote }) {
      const firstUrl = useImageUrl(loadImage, first.attachment)
      const secondUrl = useImageUrl(loadImage, second.attachment)
      const firstHeading = imageHeading(first, t)
      const secondHeading = imageHeading(second, t)
      const dimensionsDiffer = first.attachment.width * second.attachment.height
        !== second.attachment.width * first.attachment.height
      const bothReady = firstUrl.status === 'ready' && firstUrl.src !== null
        && secondUrl.status === 'ready' && secondUrl.src !== null
      const anyError = firstUrl.status === 'error' || secondUrl.status === 'error'
      return h('div', { className: 'dssi-slider-wrap' },
        h('div', {
          className: 'dssi-slider-stage',
          style: { '--dssi-compare-pos': `${slider}%` },
        },
        bothReady ? h('img', {
          className: 'dssi-slider-img',
          src: firstUrl.src,
          alt: firstHeading,
          draggable: false,
        }) : null,
        bothReady ? h('img', {
          className: 'dssi-slider-img dssi-slider-img--after',
          src: secondUrl.src,
          alt: secondHeading,
          draggable: false,
          style: { clipPath: `inset(0 0 0 ${slider}%)` },
        }) : null,
        bothReady ? h('div', { className: 'dssi-slider-divider', 'aria-hidden': 'true' },
          h('span', { className: 'dssi-slider-handle' }, '↔')) : null,
        bothReady ? h('span', { className: 'dssi-slider-label dssi-slider-label--first' }, firstHeading) : null,
        bothReady ? h('span', { className: 'dssi-slider-label dssi-slider-label--second' }, secondHeading) : null,
        anyError
          ? h('div', { className: 'dssi-compare-error dssi-slider-error' },
            h('span', null, t('image.failed')),
            h('div', { className: 'dssi-slider-retry' },
              h('button', {
                type: 'button',
                className: 'dssi-lb-button',
                onClick: () => { firstUrl.retry(); secondUrl.retry() },
              }, t('image.retry'))))
          : bothReady
            ? h('input', {
              type: 'range',
              min: 0,
              max: 100,
              step: 0.5,
              value: slider,
              className: 'dssi-slider-range',
              'aria-label': t('compare.dragHint'),
              onChange: event => setSlider(Number(event.target.value)),
            })
            : h('div', { className: 'dssi-slider-loading' }, h(LoadingBlock, { label: t('image.loading') }))),
        bothReady ? h('div', { className: 'dssi-slider-hint' },
          t('compare.dragHint'),
          dimensionsDiffer ? h('span', { className: 'dssi-slider-warning' }, t('compare.differentSize')) : null) : null,
        h('div', { className: 'dssi-slider-notes' },
          h(CompareNote, { image: first, note: noteFor(notes, first.attachment.attachmentId), t, onEditNote }),
          h(CompareNote, { image: second, note: noteFor(notes, second.attachment.attachmentId), t, onEditNote })))
    }

    function ComparisonView({ images, notes, loadImage, t, onClose, onEditNote, keysDisabled }) {
      const [mode, setMode] = useState(images.length === 2 ? 'slider' : 'side')
      const [slider, setSlider] = useState(50)
      const closeRef = useRef(null)
      const two = images.length === 2

      useEffect(() => {
        const previous = document.activeElement
        closeRef.current?.focus()
        const overflow = document.body.style.overflow
        document.body.style.overflow = 'hidden'
        return () => {
          document.body.style.overflow = overflow
          if (previous instanceof HTMLElement) previous.focus()
        }
      }, [])

      useEffect(() => {
        if (keysDisabled) return
        const onKeyDown = (event) => {
          if (event.key !== 'Escape') return
          event.preventDefault()
          event.stopPropagation()
          onClose()
        }
        window.addEventListener('keydown', onKeyDown)
        return () => window.removeEventListener('keydown', onKeyDown)
      }, [keysDisabled, onClose])

      const content = h('div', {
        className: 'dssi-compare',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': t('compare.title'),
        onClick: onClose,
      },
      h('div', { className: 'dssi-compare-content', onClick: event => event.stopPropagation() },
        h('div', { className: 'dssi-compare-head' },
          h('div', { className: 'dssi-compare-heading' },
            h('div', { className: 'dssi-compare-title' }, t('compare.title')),
            h('div', { className: 'dssi-compare-subtitle' }, t('view.count', { count: images.length }))),
          two ? h('div', { className: 'dssi-compare-modes' },
            h('button', {
              type: 'button',
              className: `dssi-compare-mode${mode === 'slider' ? ' is-active' : ''}`,
              onClick: () => setMode('slider'),
            }, t('compare.slider')),
            h('button', {
              type: 'button',
              className: `dssi-compare-mode${mode === 'side' ? ' is-active' : ''}`,
              onClick: () => setMode('side'),
            }, t('compare.side'))) : null,
          h('button', {
            ref: closeRef,
            type: 'button',
            className: 'dssi-lb-close dssi-compare-close',
            'aria-label': t('compare.close'),
            onClick: onClose,
          }, '×')),
        mode === 'slider' && two
          ? h(SliderCompare, {
            first: images[0],
            second: images[1],
            notes,
            loadImage,
            t,
            slider,
            setSlider,
            onEditNote,
          })
          : h('div', { className: `dssi-compare-grid dssi-compare-grid--${images.length}` },
            images.map((image, index) => h(ComparePanel, {
              key: image.key,
              image,
              index,
              note: noteFor(notes, image.attachment.attachmentId),
              loadImage,
              t,
              onEditNote,
            })))))

      return ReactDOM.createPortal(content, document.body)
    }

    function ChatImageTile({ image, index, loadImage, t, onOpen, single }) {
      const mediaRef = useRef(null)
      const visible = useInViewport(mediaRef, '300px 0px')
      const { src, status, retry } = useImageUrl(loadImage, image.attachment, visible)
      const heading = imageHeading(image, t)
      const caption = image.caption !== undefined && image.caption !== heading ? image.caption : undefined
      const aspectRatio = imageAspectRatio(image)
      const portrait = aspectRatio !== null && aspectRatio < 0.72
      const horizontal = portrait
      const tileClass = [
        'dssi-inline-tile',
        single ? 'dssi-inline-tile--single' : '',
        horizontal ? 'dssi-inline-tile--portrait' : '',
      ].filter(Boolean).join(' ')
      const tileStyle = aspectRatio === null ? undefined : { '--dssi-ar': String(aspectRatio) }
      return h('figure', { className: tileClass, style: tileStyle },
        h('div', {
          ref: mediaRef,
          className: 'dssi-inline-media',
          role: 'button',
          tabIndex: 0,
          'aria-label': `${heading} — ${t('tool.open')}`,
          title: image.path === '' ? heading : image.path,
          onClick: () => onOpen(index),
          onKeyDown: (event) => {
            if (event.target !== event.currentTarget) return
            if (event.key !== 'Enter' && event.key !== ' ') return
            event.preventDefault()
            onOpen(index)
          },
        },
        status === 'error'
          ? h('span', { className: 'dssi-inline-error' },
            h('span', null, t('image.failed')),
            h('button', {
              type: 'button',
              className: 'dssi-link-button',
              onClick: (event) => {
                event.stopPropagation()
                retry()
              },
            }, t('image.retry')))
          : src === null
            ? h('span', { className: 'dssi-inline-loading', 'aria-label': t('image.loading') },
              h('span', { className: 'dssi-spinner', 'aria-hidden': 'true' }))
            : h('img', { src, alt: heading, draggable: false, loading: 'lazy', decoding: 'async' })),
        h('figcaption', { className: 'dssi-inline-caption' },
          h('span', { className: 'dssi-inline-title', title: heading }, heading),
          caption === undefined ? null : h('span', { className: 'dssi-inline-text' }, caption)))
    }

    function ShowImageChatNode({ node, loadImage, eventSource, notesApi, t }) {
      const data = node.data
      const subscribe = useCallback(
        listener => eventSource === undefined ? () => {} : eventSource.subscribe(listener),
        [eventSource],
      )
      const getSnapshot = useCallback(
        () => eventSource === undefined ? null : eventSource.getSnapshot(),
        [eventSource],
      )
      const windowSnapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
      const images = useMemo(() => {
        if (windowSnapshot === null || typeof data.turn !== 'number') return []
        return collectShownImagesForTurn(windowSnapshot.entries, data.turn)
      }, [windowSnapshot, data.turn])
      const [openIndex, setOpenIndex] = useState(null)
      const [compareOpen, setCompareOpen] = useState(false)
      const [noteTarget, setNoteTarget] = useState(null)
      const [notes, setNotes] = useState(emptyNotes())
      const [notesState, setNotesState] = useState('loading')

      useEffect(() => {
        if (notesApi === undefined || notesApi === null) {
          setNotesState('error')
          return undefined
        }
        let live = true
        setNotesState('loading')
        Promise.resolve()
          .then(() => notesApi.load())
          .then((value) => {
            if (!live) return
            setNotes(copyNotes(normalizeNotes(value)))
            setNotesState('ready')
          })
          .catch(() => { if (live) setNotesState('error') })
        return () => { live = false }
      }, [])

      useEffect(() => {
        if (openIndex !== null && openIndex >= images.length) setOpenIndex(images.length === 0 ? null : images.length - 1)
      }, [images.length, openIndex])

      if (images.length === 0 || images[0].seq !== data.seq) return null
      const single = images.length === 1
      const noteTargetImage = noteTarget === null ? null : images.find(image => image.key === noteTarget) ?? null
      const openNoteEditor = (image) => setNoteTarget(image.key)
      const saveNoteValue = async (image, text) => {
        if (notesApi === undefined || notesApi === null) throw new Error('notes unavailable')
        const saved = await notesApi.save(image.attachment.attachmentId, text)
        setNotes(current => {
          const next = copyNotes(current)
          if (saved === null) delete next[image.attachment.attachmentId]
          else next[image.attachment.attachmentId] = saved
          return next
        })
      }
      return h('figure', { className: 'dssi-inline' },
        h('div', { className: `dssi-inline-grid${single ? ' dssi-inline-grid--single' : ''}` },
          images.map((image, index) => h(ChatImageTile, {
            key: image.key,
            image,
            index,
            loadImage,
            t,
            single,
            onOpen: setOpenIndex,
          }))),
        h('div', { className: 'dssi-inline-actions' },
          h('span', { className: 'dssi-inline-count' }, t('view.count', { count: images.length })),
          h('button', {
            type: 'button',
            className: 'dssi-link-button',
            disabled: notesApi === undefined || notesApi === null,
            onClick: () => openNoteEditor(images[0]),
          }, notesState === 'error' ? t('notes.loadError') : t('notes.add')),
          images.length >= 2
            ? h('button', {
              type: 'button',
              className: 'dssi-link-button',
              onClick: () => setCompareOpen(true),
            }, t('compare.action'))
            : null),
        openIndex === null ? null : h(Lightbox, {
          images,
          index: openIndex,
          onClose: () => setOpenIndex(null),
          onIndex: setOpenIndex,
          loadImage,
          notes,
          onEditNote: openNoteEditor,
          t,
        }),
        compareOpen && images.length >= 2 ? h(ComparisonView, {
          images,
          notes,
          loadImage,
          t,
          onClose: () => setCompareOpen(false),
          onEditNote: openNoteEditor,
          keysDisabled: noteTarget !== null,
        }) : null,
        noteTargetImage === null ? null : h(NoteEditor, {
          image: noteTargetImage,
          note: noteFor(notes, noteTargetImage.attachment.attachmentId),
          t,
          serviceAvailable: notesApi !== undefined && notesApi !== null,
          serviceMessage: t('notes.serviceUnavailable'),
          canSend: false,
          onClose: () => setNoteTarget(null),
          onSave: (text) => saveNoteValue(noteTargetImage, text),
          onDelete: () => saveNoteValue(noteTargetImage, ''),
        }))
    }

    function TailImage({ image, index, loadImage, t, onOpen, enabled }) {
      const mediaRef = useRef(null)
      const visible = useInViewport(mediaRef, '300px 0px')
      const { src, status, retry } = useImageUrl(loadImage, image.attachment, enabled && visible)
      const heading = imageHeading(image, t)
      const caption = image.caption !== undefined && image.caption !== heading ? image.caption : undefined
      const activate = () => onOpen(index)
      return h('figure', { className: 'dssi-tail-item' },
        h('div', {
          ref: mediaRef,
          className: 'dssi-tail-media',
          role: 'button',
          tabIndex: 0,
          'aria-label': `${heading} — ${t('tool.open')}`,
          title: image.path === '' ? heading : image.path,
          onClick: activate,
          onKeyDown: (event) => {
            if (event.target !== event.currentTarget) return
            if (event.key !== 'Enter' && event.key !== ' ') return
            event.preventDefault()
            activate()
          },
        },
        status === 'error'
          ? h('span', { className: 'dssi-tail-error' },
            h('span', null, t('image.failed')),
            h('button', {
              type: 'button',
              className: 'dssi-link-button',
              onClick: (event) => {
                event.stopPropagation()
                retry()
              },
            }, t('image.retry')))
          : src === null
            ? h('span', { className: 'dssi-tail-loading', 'aria-label': t('image.loading') },
              h('span', { className: 'dssi-spinner', 'aria-hidden': 'true' }))
            : h('img', { src, alt: heading, draggable: false, loading: 'lazy', decoding: 'async' })),
        h('figcaption', { className: 'dssi-tail-caption' },
          h('span', { className: 'dssi-tail-title', title: heading }, heading),
          caption === undefined ? null : h('span', { className: 'dssi-tail-text' }, caption)))
    }

    function ShowImagesTurnTail({ turn, eventSource, loadImage, t }) {
      const containerRef = useRef(null)
      const visible = useInViewport(containerRef)
      const [openIndex, setOpenIndex] = useState(null)
      const subscribe = useCallback(
        listener => eventSource === undefined ? () => {} : eventSource.subscribe(listener),
        [eventSource],
      )
      const getSnapshot = useCallback(
        () => eventSource === undefined ? null : eventSource.getSnapshot(),
        [eventSource],
      )
      const windowSnapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
      const images = useMemo(
        () => collectShownImagesForTurn(windowSnapshot === null ? [] : windowSnapshot.entries, turn.turn),
        [windowSnapshot, turn.turn],
      )
      if (images.length === 0) return null
      const single = images.length === 1
      return h('section', { ref: containerRef, className: 'dssi-tail', 'data-session-images-tail': '' },
        h('div', { className: 'dssi-tail-head' },
          h('span', { className: 'dssi-tail-label' }, t('tail.title')),
          h('span', { className: 'dssi-tail-meta' },
            h('span', null, t('tail.count', { count: images.length })),
            h('span', null, t('tail.hint')))),
        h('div', { className: `dssi-tail-grid${single ? ' dssi-tail-grid--single' : ''}` },
          images.map((image, index) => h(TailImage, {
            key: image.key,
            image,
            index,
            loadImage,
            t,
            onOpen: setOpenIndex,
            enabled: visible,
          }))),
        openIndex === null ? null : h(Lightbox, {
          images,
          index: openIndex,
          onClose: () => setOpenIndex(null),
          onIndex: setOpenIndex,
          loadImage,
          t,
        }))
    }

    function ImageCard({
      image, index, onOpen, loadImage, t, note, onEditNote, selectable, selected, onToggle,
    }) {
      const mediaRef = useRef(null)
      const visible = useInViewport(mediaRef)
      const heading = imageHeading(image, t)
      const caption = image.caption !== undefined && image.caption !== heading ? image.caption : undefined
      const path = typeof image.path === 'string' ? image.path : ''
      const aspectRatio = imageAspectRatio(image)
      const portrait = aspectRatio !== null && aspectRatio < 0.72
      const cardClass = [
        'dssi-card',
        selected ? 'is-selected' : '',
        portrait ? 'dssi-card--portrait' : '',
      ].filter(Boolean).join(' ')
      const cardStyle = aspectRatio === null ? undefined : { '--dssi-ar': String(aspectRatio) }
      const activate = () => {
        if (selectable) onToggle(image)
        else onOpen(index)
      }
      const label = selectable
        ? `${selected ? t('card.unselect') : t('card.select')} — ${heading}`
        : `${heading} — ${t('tool.open')}`
      return h('article', { className: cardClass, style: cardStyle },
        h('div', {
          ref: mediaRef,
          className: 'dssi-card-media',
          role: 'button',
          tabIndex: 0,
          'aria-pressed': selectable ? selected : undefined,
          onClick: activate,
          onKeyDown: (event) => {
            if (event.target !== event.currentTarget) return
            if (event.key !== 'Enter' && event.key !== ' ') return
            event.preventDefault()
            activate()
          },
          'aria-label': label,
          title: path === '' ? heading : path,
        },
        h('span', {
          className: `dssi-badge${image.source === 'shown' ? ' dssi-badge--shown' : ''}`,
        }, sourceLabel(image, t)),
        selectable ? h('span', {
          className: `dssi-select-mark${selected ? ' is-selected' : ''}`,
          'aria-hidden': 'true',
        }, selected ? '✓' : '') : null,
        h(ImageSurface, { image, loadImage, t, className: 'dssi-card-img', compact: true, enabled: visible })),
        h('div', { className: 'dssi-card-body' },
          h('div', { className: 'dssi-card-title', title: heading }, heading),
          caption === undefined ? null : h('div', { className: 'dssi-card-caption' }, caption),
          h('div', { className: 'dssi-card-meta' },
            imageTurnLabel(image, t) === null ? null : h('span', { className: 'dssi-card-turn' }, imageTurnLabel(image, t)),
            h('span', null, formatDimensions(image.attachment.width, image.attachment.height)),
            h('span', null, formatTime(image.time)),
            path === '' ? null : h('span', { className: 'dssi-card-path', title: path }, shortPath(path))),
          note === null
            ? h('button', {
              type: 'button',
              className: 'dssi-note-add',
              onClick: (event) => {
                event.stopPropagation()
                onEditNote(image)
              },
            }, `+ ${t('notes.add')}`)
            : h('div', { className: 'dssi-card-note' },
              h('div', { className: 'dssi-card-note-head' },
                h('span', { className: 'dssi-card-note-label' }, t('notes.title')),
                h('button', {
                  type: 'button',
                  className: 'dssi-link-button',
                  onClick: (event) => {
                    event.stopPropagation()
                    onEditNote(image)
                  },
                }, t('notes.edit'))),
              h('div', { className: 'dssi-card-note-text' }, note.text))))
    }

    function EmptyState({ t }) {
      return h('div', { className: 'dssi-empty' },
        h('div', { className: 'dssi-empty-icon', 'aria-hidden': 'true' },
          h('svg', { width: 52, height: 52, viewBox: '0 0 52 52', fill: 'none' },
            h('rect', { x: 6, y: 10, width: 40, height: 32, rx: 6, stroke: 'currentColor', strokeWidth: 1.6 }),
            h('circle', { cx: 18, cy: 21, r: 3, stroke: 'currentColor', strokeWidth: 1.6 }),
            h('path', { d: 'M9 37l9-9 7 7 5-5 12 12', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round' }))),
        h('div', { className: 'dssi-empty-title' }, t('view.emptyTitle')),
        h('div', { className: 'dssi-empty-body' }, t('view.emptyBody')),
        h('div', { className: 'dssi-empty-tip' }, t('view.emptyTip')))
    }

    function cleanupLoadError(error, t) {
      const status = error !== null && typeof error === 'object' && typeof error.status === 'number'
        ? error.status
        : 0
      if (error !== null && typeof error === 'object' && error.code === 'cleanup not mounted') return t('cleanup.notMounted')
      if (error !== null && typeof error === 'object' && error.code === 'stored session logs are unreadable') return t('cleanup.storedUnreadable')
      if (status === 404) return t('cleanup.hostMissing')
      if (status === 503) return t('cleanup.hostUnavailable')
      if (status === 500 && typeof error.detail === 'string' && error.detail !== '') {
        return t('cleanup.failedDetail', { detail: error.detail })
      }
      return t('cleanup.serviceUnavailable')
    }

    function cleanupRunError(error, t) {
      const status = error !== null && typeof error === 'object' && typeof error.status === 'number'
        ? error.status
        : 0
      if (status === 409) return t('cleanup.busy')
      if (error !== null && typeof error === 'object' && error.code === 'cleanup not mounted') return t('cleanup.notMounted')
      if (error !== null && typeof error === 'object' && error.code === 'stored session logs are unreadable') return t('cleanup.storedUnreadable')
      if (status === 404) return t('cleanup.hostMissing')
      if (status === 503) return t('cleanup.hostUnavailable')
      if (status === 500 && typeof error.detail === 'string' && error.detail !== '') {
        return t('cleanup.failedDetail', { detail: error.detail })
      }
      return t('cleanup.failed')
    }

    function CleanupGroup({
      t, kind, label, summary, sessions, selected, busy, pending, onToggle, onToggleAll, onClean,
    }) {
      const allSelected = sessions.length > 0 && sessions.every(session => selected.has(session.id))
      const actionLabel = kind === 'archived' ? t('cleanup.cleanArchived') : t('cleanup.cleanDeleted')
      return h('section', { className: 'dssi-cleanup-group' },
        h('div', { className: 'dssi-cleanup-group-head' },
          h('div', { className: 'dssi-cleanup-group-copy' },
            h('div', { className: 'dssi-cleanup-group-title' }, label),
            h('div', { className: 'dssi-cleanup-group-meta' },
              `${t('cleanup.sessions', { count: summary.sessions })} · ${t('cleanup.images', { count: summary.images })} · ${t('cleanup.bytes', { size: formatBytes(summary.bytes) })}`)),
          sessions.length > 0 && pending === null
            ? h('button', {
              type: 'button',
              className: 'dssi-button dssi-cleanup-group-action',
              disabled: busy,
              onClick: onClean,
            }, actionLabel)
            : null),
        sessions.length === 0
          ? h('div', { className: 'dssi-cleanup-group-empty' }, t('cleanup.groupEmpty'))
          : h('div', { className: 'dssi-cleanup-group-body' },
            h('div', { className: 'dssi-cleanup-group-toolbar' },
              h('label', { className: 'dssi-cleanup-select-all' },
                h('input', {
                  type: 'checkbox',
                  checked: allSelected,
                  disabled: busy,
                  onChange: onToggleAll,
                }),
                h('span', null, t('cleanup.selectAll'))),
              h('span', { className: 'dssi-cleanup-group-hint' }, t('cleanup.groupHint'))),
            h('div', { className: 'dssi-cleanup-session-list' },
              sessions.map((session) => {
                const isSelected = selected.has(session.id)
                const title = session.title === '' ? t('cleanup.sessionFallback') : session.title
                const meta = [session.id.replace(/^session-/u, '')]
                if (session.cwd !== '') meta.push(shortPath(session.cwd))
                if (session.createdAt > 0) meta.push(formatTime(session.createdAt))
                return h('label', {
                  key: session.id,
                  className: `dssi-cleanup-session${isSelected ? ' is-selected' : ''}`,
                  title: session.id,
                },
                h('input', {
                  type: 'checkbox',
                  checked: isSelected,
                  disabled: busy,
                  onChange: () => onToggle(session.id),
                  'aria-label': t('cleanup.selectSession', { id: session.id }),
                }),
                h('span', { className: 'dssi-cleanup-session-copy' },
                  h('span', { className: 'dssi-cleanup-session-title' }, title),
                  h('span', { className: 'dssi-cleanup-session-meta' }, meta.join(' · '))),
                h('span', { className: 'dssi-cleanup-session-size' },
                  `${t('cleanup.images', { count: session.images })} · ${t('cleanup.bytes', { size: formatBytes(session.bytes) })}`))
              }))))
    }

    function CleanupPanel({ t, onClose, embedded = false }) {
      const [status, setStatus] = useState('loading')
      const [summary, setSummary] = useState(null)
      const [removed, setRemoved] = useState(null)
      const [error, setError] = useState(null)
      const [busy, setBusy] = useState(false)
      const [reload, setReload] = useState(0)
      const [selectedIds, setSelectedIds] = useState([])
      const [pending, setPending] = useState(null)

      useEffect(() => {
        let live = true
        setStatus('loading')
        setError(null)
        setSummary(null)
        setRemoved(null)
        setSelectedIds([])
        setPending(null)
        fetchCleanupSummary(reload > 0)
          .then((value) => {
            if (!live) return
            setSummary(value)
            setStatus('ready')
          })
          .catch((reason) => {
            if (!live) return
            setError(cleanupLoadError(reason, t))
            setStatus('error')
          })
        return () => { live = false }
      }, [t, reload])

      useEffect(() => {
        if (summary === null) return
        const available = new Set([
          ...summary.archivedSessions.map(session => session.id),
          ...summary.deletedSessions.map(session => session.id),
        ])
        setSelectedIds((current) => {
          const next = current.filter(id => available.has(id))
          return next.length === current.length ? current : next
        })
      }, [summary])

      const sessions = summary === null ? [] : [...summary.archivedSessions, ...summary.deletedSessions]
      const selected = new Set(selectedIds)
      const selectedSessions = sessions.filter(session => selected.has(session.id))
      const selectedStats = selectedSessions.reduce((stats, session) => ({
        sessions: stats.sessions + 1,
        images: stats.images + session.images,
        bytes: stats.bytes + session.bytes,
      }), { sessions: 0, images: 0, bytes: 0 })

      const toggleSession = (sessionId) => {
        setPending(null)
        setSelectedIds(current => current.includes(sessionId)
          ? current.filter(id => id !== sessionId)
          : [...current, sessionId])
      }

      const toggleGroup = (groupSessions) => {
        setPending(null)
        const ids = groupSessions.map(session => session.id)
        setSelectedIds((current) => {
          const currentSet = new Set(current)
          const all = ids.length > 0 && ids.every(id => currentSet.has(id))
          if (all) return current.filter(id => !ids.includes(id))
          for (const id of ids) currentSet.add(id)
          return [...currentSet]
        })
      }

      const requestCleanup = (options) => {
        const groups = Array.isArray(options.groups) ? new Set(options.groups) : undefined
        const ids = Array.isArray(options.sessionIds) ? new Set(options.sessionIds) : undefined
        const targets = sessions.filter(session => (
          (groups === undefined || groups.has(session.kind))
          && (ids === undefined || ids.has(session.id))
        ))
        if (targets.length === 0) return
        const stats = targets.reduce((value, session) => ({
          sessions: value.sessions + 1,
          images: value.images + session.images,
          bytes: value.bytes + session.bytes,
        }), { sessions: 0, images: 0, bytes: 0 })
        setError(null)
        setPending({ options, ...stats })
      }

      const run = async (options) => {
        if (busy) return
        setBusy(true)
        setError(null)
        setPending(null)
        try {
          const value = await runImageCleanup(options)
          setSummary(value.summary)
          setRemoved(value.removed)
          setSelectedIds([])
          setStatus('done')
        } catch (reason) {
          setError(cleanupRunError(reason, t))
          setStatus('ready')
        } finally {
          setBusy(false)
        }
      }

      const retry = () => setReload(value => value + 1)
      const total = summary === null ? null : summary.total
      const showGroups = status !== 'done' && summary !== null && summary.total.sessions > 0
      const showWarning = status === 'ready' && summary !== null && summary.total.images > 0
      return h('div', { className: `dssi-cleanup-body${embedded ? ' dssi-cleanup-body--embedded' : ''}` },
        embedded ? null : h('p', { className: 'dssi-cleanup-description' }, t('cleanup.description')),
        embedded ? null : h('p', { className: 'dssi-cleanup-legacy' }, t('cleanup.legacyNote')),
        status === 'loading'
          ? h('div', { className: 'dssi-cleanup-state' }, h(LoadingBlock, { label: t('cleanup.loading') }))
          : null,
        status === 'error'
          ? h('div', { className: 'dssi-cleanup-error-block' },
            h('div', { className: 'dssi-cleanup-error' }, error),
            h('button', { type: 'button', className: 'dssi-button', onClick: retry }, t('cleanup.retry')))
          : null,
        status !== 'done' && total !== null
          ? h('div', { className: 'dssi-cleanup-summary' },
            h('div', { className: 'dssi-cleanup-row' },
              h('span', null, t('cleanup.archived')),
              h('span', null, `${t('cleanup.sessions', { count: summary.archived.sessions })} · ${t('cleanup.images', { count: summary.archived.images })} · ${t('cleanup.bytes', { size: formatBytes(summary.archived.bytes) })}`)),
            h('div', { className: 'dssi-cleanup-row' },
              h('span', null, t('cleanup.deleted')),
              h('span', null, `${t('cleanup.sessions', { count: summary.deleted.sessions })} · ${t('cleanup.images', { count: summary.deleted.images })} · ${t('cleanup.bytes', { size: formatBytes(summary.deleted.bytes) })}`)),
            h('div', { className: 'dssi-cleanup-total' },
              t('cleanup.total', {
                sessions: total.sessions,
                images: total.images,
                size: formatBytes(total.bytes),
              })))
          : null,
        status !== 'done' && total !== null && total.images === 0
          ? h('div', { className: 'dssi-cleanup-none' }, t('cleanup.none'))
          : null,
        summary !== null && !summary.archiveRegistryAvailable
          ? h('div', { className: 'dssi-cleanup-note' }, t('cleanup.archiveUnavailable'))
          : null,
        summary !== null && summary.skippedActive > 0
          ? h('div', { className: 'dssi-cleanup-note' }, t('cleanup.skippedActive', { count: summary.skippedActive }))
          : null,
        showWarning
          ? h('div', { className: 'dssi-cleanup-warning' },
            h('div', null, t('cleanup.warning')),
            h('div', null, t('cleanup.shared')))
          : null,
        showGroups
          ? h('div', { className: 'dssi-cleanup-groups' },
            h(CleanupGroup, {
              t,
              kind: 'archived',
              label: t('cleanup.archived'),
              summary: summary.archived,
              sessions: summary.archivedSessions,
              selected,
              busy,
              pending,
              onToggle: toggleSession,
              onToggleAll: () => toggleGroup(summary.archivedSessions),
              onClean: () => requestCleanup({ groups: ['archived'] }),
            }),
            h(CleanupGroup, {
              t,
              kind: 'deleted',
              label: t('cleanup.deleted'),
              summary: summary.deleted,
              sessions: summary.deletedSessions,
              selected,
              busy,
              pending,
              onToggle: toggleSession,
              onToggleAll: () => toggleGroup(summary.deletedSessions),
              onClean: () => requestCleanup({ groups: ['deleted'] }),
            }))
          : null,
        status === 'done' && removed !== null
          ? h('div', { className: 'dssi-cleanup-result' },
            h('div', { className: 'dssi-cleanup-result-title' }, t('cleanup.done')),
            h('div', null, t('cleanup.removed', {
              sessions: removed.sessions,
              images: removed.images,
              attachments: removed.attachments,
              previews: removed.previews,
            })),
            removed.failed > 0
              ? h('div', { className: 'dssi-cleanup-note' }, t('cleanup.failedCount', { count: removed.failed }))
              : null)
          : null,
        error !== null && status !== 'error' ? h('div', { className: 'dssi-cleanup-error' }, error) : null,
        pending === null && status === 'ready' && selectedStats.sessions > 0
          ? h('div', { className: 'dssi-cleanup-selected' },
            t('cleanup.selected', {
              sessions: selectedStats.sessions,
              images: selectedStats.images,
              size: formatBytes(selectedStats.bytes),
            }))
          : null,
        pending !== null
          ? h('div', { className: 'dssi-cleanup-confirm' },
            h('div', { className: 'dssi-cleanup-confirm-text' },
              t('cleanup.confirmBody', {
                sessions: pending.sessions,
                images: pending.images,
                size: formatBytes(pending.bytes),
              })),
            h('div', { className: 'dssi-note-actions' },
              h('button', {
                type: 'button',
                className: 'dssi-button',
                disabled: busy,
                onClick: () => setPending(null),
              }, t('cleanup.cancel')),
              h('div', { className: 'dssi-note-actions-spacer' }),
              h('button', {
                type: 'button',
                className: 'dssi-button dssi-button--primary',
                disabled: busy,
                onClick: () => void run(pending.options),
              }, busy ? t('cleanup.running') : t('cleanup.confirmSelected'))))
          : h('div', { className: 'dssi-note-actions' },
            typeof onClose === 'function'
              ? h('button', {
                type: 'button',
                className: 'dssi-button',
                disabled: busy,
                onClick: onClose,
              }, status === 'done' ? t('cleanup.close') : t('cleanup.cancel'))
              : null,
            status === 'done' || (status === 'ready' && embedded)
              ? h('button', {
                type: 'button',
                className: 'dssi-button',
                disabled: busy,
                onClick: retry,
              }, t('cleanup.refresh'))
              : null,
            h('div', { className: 'dssi-note-actions-spacer' }),
            status === 'ready'
              ? (selectedStats.sessions > 0
                ? h('button', {
                  type: 'button',
                  className: 'dssi-button dssi-button--primary',
                  disabled: busy,
                  onClick: () => requestCleanup({ sessionIds: selectedSessions.map(session => session.id) }),
                }, t('cleanup.cleanSelected'))
                : h('span', { className: 'dssi-cleanup-no-selection' }, t('cleanup.noSelection')))
              : null))
    }

    function CleanupDialog({ onClose, t }) {
      useEffect(() => {
        const previous = document.body.style.overflow
        document.body.style.overflow = 'hidden'
        return () => {
          document.body.style.overflow = previous
        }
      }, [])

      useEffect(() => {
        const onKeyDown = (event) => {
          if (event.isComposing === true) return
          if (event.key !== 'Escape') return
          event.preventDefault()
          event.stopPropagation()
          onClose()
        }
        window.addEventListener('keydown', onKeyDown, true)
        return () => window.removeEventListener('keydown', onKeyDown, true)
      }, [onClose])

      const content = h('div', {
        className: 'dssi-note-modal',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': t('cleanup.title'),
        onClick: onClose,
      },
      h('div', { className: 'dssi-note-panel dssi-cleanup-panel', onClick: event => event.stopPropagation() },
        h('div', { className: 'dssi-note-panel-head' },
          h('div', { className: 'dssi-note-panel-title' }, t('cleanup.title'))),
        h('button', {
          type: 'button',
          className: 'dssi-note-close',
          'aria-label': t('cleanup.close'),
          onClick: onClose,
        }, '×'),
        h(CleanupPanel, { t, onClose, embedded: false })))
      return ReactDOM.createPortal(content, document.body)
    }

    function SettingsCleanupIcon({ size = 16 }) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.4,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
      },
      h('rect', { x: 1.5, y: 3.5, width: 13, height: 9, rx: 1.5 }),
      h('circle', { cx: 5, cy: 6.5, r: 1.1 }),
      h('path', { d: 'M2.5 11l3-3 2.5 2.5 2-2 3 2.5' }))
    }

    function SettingsCleanupSection({ t }) {
      return h('div', { className: 'dssi-settings-section' },
        h('h3', { className: 'dssi-settings-title' }, t('cleanup.settingsTitle')),
        h('p', { className: 'dssi-settings-text' }, t('cleanup.settingsBody')),
        h('p', { className: 'dssi-settings-note' }, t('cleanup.legacyNote')),
        h(CleanupPanel, { t, embedded: true }))
    }

    function SessionImagesView({ eventSource, loadImage, loadOlder, notesApi, sendToModel, t }) {
      const subscribe = useCallback(listener => eventSource.subscribe(listener), [eventSource])
      const getSnapshot = useCallback(() => eventSource.getSnapshot(), [eventSource])
      const windowSnapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
      const images = useMemo(() => collectImages(windowSnapshot.entries), [windowSnapshot])
      const [openIndex, setOpenIndex] = useState(null)
      const [loadingOlder, setLoadingOlder] = useState(false)
      const [showJump, setShowJump] = useState(false)
      const [notes, setNotes] = useState(emptyNotes)
      const [notesState, setNotesState] = useState('loading')
      const [notesReload, setNotesReload] = useState(0)
      const [noteTarget, setNoteTarget] = useState(null)
      const [cleanupOpen, setCleanupOpen] = useState(false)
      const [compareMode, setCompareMode] = useState(false)
      const [selectedKeys, setSelectedKeys] = useState([])
      const [compareOpen, setCompareOpen] = useState(false)
      const [compareHint, setCompareHint] = useState(null)
      const scrollerRef = useRef(null)
      const stickToBottom = useRef(true)

      useEffect(() => {
        if (notesApi === undefined || notesApi === null) {
          setNotesState('error')
          return undefined
        }
        let live = true
        setNotesState('loading')
        Promise.resolve()
          .then(() => notesApi.load())
          .then((value) => {
            if (!live) return
            setNotes(normalizeNotes(value))
            setNotesState('ready')
          })
          .catch(() => {
            if (live) setNotesState('error')
          })
        return () => { live = false }
      }, [notesApi, notesReload])

      useEffect(() => {
        if (openIndex === null) return
        if (openIndex >= images.length) setOpenIndex(images.length === 0 ? null : images.length - 1)
      }, [images.length, openIndex])

      useEffect(() => {
        if (selectedKeys.length === 0) return
        const present = new Set(images.map(image => image.key))
        const next = selectedKeys.filter(key => present.has(key))
        if (next.length !== selectedKeys.length) setSelectedKeys(next)
      }, [images, selectedKeys])

      useEffect(() => {
        if (compareOpen && selectedKeys.length < 2) setCompareOpen(false)
      }, [compareOpen, selectedKeys.length])

      const noteTargetImage = useMemo(() => (
        noteTarget === null ? null : images.find(image => image.key === noteTarget) ?? null
      ), [images, noteTarget])

      useEffect(() => {
        if (noteTarget !== null && noteTargetImage === null) setNoteTarget(null)
      }, [noteTarget, noteTargetImage])

      const selectedImages = useMemo(() => {
        const byKey = new Map(images.map(image => [image.key, image]))
        return selectedKeys.map(key => byKey.get(key)).filter(Boolean)
      }, [images, selectedKeys])
      const notesCount = useMemo(() => Object.keys(notes).length, [notes])

      const scrollToLatest = useCallback((behavior = 'auto') => {
        const element = scrollerRef.current
        if (element === null) return
        element.scrollTo({ top: element.scrollHeight, behavior })
      }, [])

      useEffect(() => {
        if (stickToBottom.current) scrollToLatest('auto')
      }, [images.length, scrollToLatest])

      const onScroll = useCallback(() => {
        const element = scrollerRef.current
        if (element === null) return
        const atBottom = element.scrollHeight - element.scrollTop - element.clientHeight < 96
        stickToBottom.current = atBottom
        setShowJump(!atBottom)
      }, [])

      // The Images view can be mounted inside Conversation's resident scroll
      // body. When the plugin root has no range of its own (auto-height View
      // area), hand the wheel to the nearest scrollable ancestor instead of
      // letting an inner overflow:auto box swallow it at a boundary.
      const onWheel = useCallback((event) => {
        if (event.defaultPrevented) return
        const element = scrollerRef.current
        if (element === null) return
        if (element.scrollHeight > element.clientHeight + 1) return
        let parent = element.parentElement
        while (parent !== null) {
          const overflowY = getComputedStyle(parent).overflowY
          if ((overflowY === 'auto' || overflowY === 'scroll')
            && parent.scrollHeight > parent.clientHeight + 1) {
            parent.scrollTop += event.deltaY
            event.preventDefault()
            return
          }
          parent = parent.parentElement
        }
      }, [])

      const onLoadOlder = useCallback(() => {
        if (loadingOlder) return
        setLoadingOlder(true)
        Promise.resolve()
          .then(() => loadOlder())
          .catch(() => {})
          .finally(() => setLoadingOlder(false))
      }, [loadOlder, loadingOlder])

      const closeLightbox = useCallback(() => setOpenIndex(null), [])
      const openLightbox = useCallback(index => setOpenIndex(index), [])

      const startCompare = useCallback(() => {
        setCompareMode(true)
        setSelectedKeys([])
        setCompareHint(null)
        setOpenIndex(null)
      }, [])

      const cancelCompare = useCallback(() => {
        setCompareMode(false)
        setSelectedKeys([])
        setCompareOpen(false)
        setCompareHint(null)
      }, [])

      const toggleSelect = useCallback((image) => {
        if (selectedKeys.includes(image.key)) {
          setSelectedKeys(selectedKeys.filter(key => key !== image.key))
          setCompareHint(null)
          return
        }
        if (selectedKeys.length >= 4) {
          setCompareHint(t('compare.max'))
          return
        }
        setCompareHint(null)
        setSelectedKeys([...selectedKeys, image.key])
      }, [selectedKeys, t])

      const openCompare = useCallback(() => {
        if (selectedKeys.length < 2) {
          setCompareHint(t('compare.min'))
          return
        }
        setOpenIndex(null)
        setCompareOpen(true)
      }, [selectedKeys.length, t])

      const closeCompare = useCallback(() => setCompareOpen(false), [])
      const openNoteEditor = useCallback(image => setNoteTarget(image.key), [])
      const closeNoteEditor = useCallback(() => setNoteTarget(null), [])

      const saveNoteForImage = useCallback(async (image, text, send) => {
        if (notesApi === undefined || notesApi === null) throw new Error('notes unavailable')
        const attachmentId = image.attachment.attachmentId
        const saved = await notesApi.save(attachmentId, text)
        setNotes((current) => {
          const next = copyNotes(current)
          if (saved === null) delete next[attachmentId]
          else next[attachmentId] = saved
          return next
        })
        if (send) {
          if (typeof sendToModel !== 'function') throw new Error('send unavailable')
          try {
            await sendToModel(noteMessage(image, text, t))
          } catch {
            const error = new Error('send failed')
            error.code = 'SEND_FAILED'
            throw error
          }
        }
      }, [notesApi, sendToModel, t])

      const deleteNoteForImage = useCallback(async (image) => {
        if (notesApi === undefined || notesApi === null) throw new Error('notes unavailable')
        const attachmentId = image.attachment.attachmentId
        await notesApi.save(attachmentId, '')
        setNotes((current) => {
          const next = copyNotes(current)
          delete next[attachmentId]
          return next
        })
      }, [notesApi])

      const noteServiceMessage = notesState === 'error'
        ? t('notes.serviceUnavailable')
        : notesState === 'loading'
          ? t('notes.loading')
          : null

      if (windowSnapshot.entries.length === 0 && windowSnapshot.hasMore) {
        return h('div', { ref: scrollerRef, className: 'dssi-root', onWheel },
          h('div', { className: 'dssi-inner' },
            h('div', { className: 'dssi-earlier' },
              h('button', {
                type: 'button',
                className: 'dssi-button',
                disabled: loadingOlder,
                onClick: onLoadOlder,
              }, loadingOlder ? t('view.loading') : t('view.loadEarlier')))))
      }

      return h('div', { ref: scrollerRef, className: 'dssi-root', onScroll, onWheel },
        h('div', { className: 'dssi-inner' },
          h('div', { className: 'dssi-header' },
            h('div', null,
              h('h2', { className: 'dssi-title' }, t('view.title')),
              h('p', { className: 'dssi-subtitle' }, t('view.subtitle'))),
            h('div', { className: 'dssi-header-actions' },
              notesCount > 0 ? h('span', { className: 'dssi-count dssi-count--muted' }, t('notes.count', { count: notesCount })) : null,
              h('span', { className: 'dssi-count' }, t('view.count', { count: images.length })),
              h('button', {
                type: 'button',
                className: 'dssi-link-button dssi-cleanup-action',
                title: t('cleanup.title'),
                onClick: () => setCleanupOpen(true),
              }, t('cleanup.action')),
              images.length >= 2
                ? compareMode
                  ? h('button', { type: 'button', className: 'dssi-button', onClick: cancelCompare }, t('compare.cancel'))
                  : h('button', { type: 'button', className: 'dssi-button dssi-button--primary', onClick: startCompare }, t('compare.action'))
                : null)),
          compareMode
            ? h('div', { className: 'dssi-compare-hint' },
              h('span', null, t('compare.hint')),
              compareHint === null ? null : h('span', { className: 'dssi-compare-hint-warn' }, compareHint))
            : null,
          notesState === 'error'
            ? h('div', { className: 'dssi-banner dssi-banner--error' },
              h('span', null, t('notes.loadError')),
              h('button', {
                type: 'button',
                className: 'dssi-link-button',
                onClick: () => setNotesReload(value => value + 1),
              }, t('image.retry')))
            : null,
          windowSnapshot.hasMore
            ? h('div', { className: 'dssi-earlier' },
              h('button', {
                type: 'button',
                className: 'dssi-button',
                disabled: loadingOlder,
                onClick: onLoadOlder,
              }, loadingOlder ? t('view.loading') : t('view.loadEarlier')))
            : null,
          images.length === 0
            ? h(EmptyState, { t })
            : h('div', { className: 'dssi-grid' },
              images.map((image, index) => h(ImageCard, {
                key: image.key,
                image,
                index,
                onOpen: openLightbox,
                loadImage,
                t,
                note: noteFor(notes, image.attachment.attachmentId),
                onEditNote: openNoteEditor,
                selectable: compareMode,
                selected: selectedKeys.includes(image.key),
                onToggle: toggleSelect,
              }))),
          compareMode
            ? h('div', { className: 'dssi-compare-bar' },
              h('span', { className: 'dssi-compare-bar-count' }, t('compare.selected', { count: selectedKeys.length })),
              h('div', { className: 'dssi-compare-bar-actions' },
                h('button', { type: 'button', className: 'dssi-button', onClick: cancelCompare }, t('compare.cancel')),
                h('button', {
                  type: 'button',
                  className: 'dssi-button dssi-button--primary',
                  disabled: selectedKeys.length < 2,
                  onClick: openCompare,
                }, t('compare.open'))))
            : null,
          images.length > 0 && showJump && !compareMode
            ? h('button', {
              type: 'button',
              className: 'dssi-latest',
              onClick: () => {
                stickToBottom.current = true
                setShowJump(false)
                scrollToLatest('smooth')
              },
            }, t('view.latest'))
            : null),
        cleanupOpen ? h(CleanupDialog, { onClose: () => setCleanupOpen(false), t }) : null,
        openIndex === null ? null : h(Lightbox, {
          images,
          index: openIndex,
          onClose: closeLightbox,
          onIndex: setOpenIndex,
          loadImage,
          t,
          notes,
          onEditNote: openNoteEditor,
          keysDisabled: noteTargetImage !== null,
        }),
        compareOpen && selectedImages.length >= 2 ? h(ComparisonView, {
          images: selectedImages,
          notes,
          loadImage,
          t,
          onClose: closeCompare,
          onEditNote: openNoteEditor,
          keysDisabled: noteTargetImage !== null,
        }) : null,
        noteTargetImage === null ? null : h(NoteEditor, {
          image: noteTargetImage,
          note: noteFor(notes, noteTargetImage.attachment.attachmentId),
          t,
          serviceAvailable: notesState === 'ready',
          serviceMessage: noteServiceMessage,
          canSend: typeof sendToModel === 'function',
          onClose: closeNoteEditor,
          onSave: (text, send) => saveNoteForImage(noteTargetImage, text, send),
          onDelete: () => deleteNoteForImage(noteTargetImage),
        }))
    }

    function ToolImageSurface({ image, loadImage, t, onOpen }) {
      const mediaRef = useRef(null)
      const visible = useInViewport(mediaRef)
      const { src, status, retry } = useImageUrl(loadImage, image.attachment, visible)
      if (status === 'error') {
        return h('div', { className: 'dssi-tool-image-error' },
          h('span', null, t('image.failed')),
          h('button', { type: 'button', className: 'dssi-link-button', onClick: retry }, t('image.retry')))
      }
      if (src === null) {
        return h('div', { ref: mediaRef, className: 'dssi-tool-image-loading' }, h(LoadingBlock, { label: t('image.loading') }))
      }
      return h('button', {
        ref: mediaRef,
        type: 'button',
        className: 'dssi-tool-media',
        onClick: onOpen,
        'aria-label': t('tool.open'),
        title: image.path === '' ? undefined : image.path,
      }, h('img', { src, alt: imageAlt(image, t), draggable: false, loading: 'lazy', decoding: 'async' }))
    }

    function ShowImageToolView({ phase, block, loadImage, t }) {
      const [open, setOpen] = useState(false)
      const meta = useMemo(
        () => phase === 'result' && block.isError !== true ? parseShowMeta(block.meta) : null,
        [phase, block.isError, block.meta],
      )
      const image = useMemo(() => meta === null ? null : {
        key: `${block.callId ?? 'show'}:meta`,
        seq: 0,
        index: 0,
        time: typeof block.time === 'number' ? block.time : 0,
        source: 'shown',
        toolName: 'show_image',
        path: meta.path,
        caption: meta.caption,
        title: meta.title,
        attachment: meta.attachment,
      }, [meta, block.callId, block.time])

      if (phase !== 'result') {
        return h('div', { className: 'dssi-tool dssi-tool--pending' },
          h('span', { className: 'dssi-spinner', 'aria-hidden': 'true' }),
          h('span', { className: 'dssi-tool-pending-label' }, t('tool.running')))
      }

      if (image === null) {
        const text = textOfContent(block.content)
        return h('div', { className: `dssi-tool${block.isError ? ' dssi-tool--error' : ''}` },
          h('div', { className: 'dssi-tool-head' },
            h('span', { className: 'dssi-tool-title' }, block.isError ? t('tool.failed') : t('tool.title')),
            h('span', { className: 'dssi-tool-state' }, t('tool.fallback'))),
          text === '' ? null : h('div', { className: block.isError ? 'dssi-tool-error' : 'dssi-tool-body' }, text))
      }

      const heading = imageHeading(image, t)
      const caption = image.caption !== undefined && image.caption !== heading ? image.caption : undefined
      return h('div', { className: 'dssi-tool' },
        h('div', { className: 'dssi-tool-head' },
          h('span', { className: 'dssi-tool-title' }, heading),
          h('span', { className: 'dssi-tool-state' }, sourceLabel(image, t))),
        h(ToolImageSurface, { image, loadImage, t, onOpen: () => setOpen(true) }),
        h('div', { className: 'dssi-tool-body' },
          caption === undefined ? null : h('div', { className: 'dssi-tool-caption' }, caption),
          h('div', { className: 'dssi-tool-meta' },
            imageTurnLabel(image, t) === null ? null : h('span', null, imageTurnLabel(image, t)),
            h('span', null, formatDimensions(image.attachment.width, image.attachment.height)),
            h('span', null, formatTime(image.time)),
            image.path === '' ? null : h('span', { className: 'dssi-tool-path', title: image.path }, shortPath(image.path)))),
        open ? h(Lightbox, {
          images: [image],
          index: 0,
          onClose: () => setOpen(false),
          onIndex: () => {},
          loadImage,
          t,
        }) : null)
    }

    // ── styles ─────────────────────────────────────────────────────────────

    const CSS = `
.dssi-root{display:flex;flex:1 1 auto;flex-direction:column;height:100%;min-height:0;width:100%;isolation:isolate;overflow-y:auto;overscroll-behavior:auto;background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-primary,#1f2329);font-family:var(--dsw-font-family,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif)}
.dssi-root *,.dssi-tool,.dssi-tool *,.dssi-inline,.dssi-inline *,.dssi-lightbox,.dssi-lightbox *{box-sizing:border-box}
.dssi-inner{flex:0 0 auto;width:100%;max-width:1120px;margin:0 auto;padding:28px 28px 96px}
.dssi-header{display:flex;align-items:flex-start;justify-content:space-between;gap:20px;margin:2px 0 22px}
.dssi-title{margin:0;font-size:20px;line-height:1.35;font-weight:650;letter-spacing:-.01em}
.dssi-subtitle{margin:6px 0 0;max-width:720px;font-size:13px;line-height:1.6;color:var(--dsw-alias-label-secondary,#646a73)}
.dssi-count{flex:none;margin-top:2px;padding:4px 10px;border:1px solid var(--dsw-alias-border-l2,rgba(31,35,41,.12));border-radius:999px;font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary,#646a73);background:var(--dsw-alias-bg-layer-1,#fff)}
.dssi-earlier{display:flex;justify-content:center;margin:0 0 18px}
.dssi-button{appearance:none;border:1px solid var(--dsw-alias-border-l2,rgba(31,35,41,.14));background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#1f2329);border-radius:8px;padding:6px 12px;font:inherit;font-size:12px;line-height:1.5;cursor:pointer}
.dssi-button:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,rgba(31,35,41,.05))}
.dssi-button:disabled{opacity:.55;cursor:default}
.dssi-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:16px;align-items:start}
.dssi-card{--dssi-card-media-h:240px;min-width:0;overflow:hidden;border:1px solid var(--dsw-alias-border-l2,rgba(31,35,41,.12));border-radius:var(--dsw-radius-lg,12px);background:var(--dsw-alias-bg-layer-1,#fff);transition:border-color .16s ease,box-shadow .16s ease,transform .16s ease;content-visibility:auto;contain-intrinsic-size:auto 320px}
.dssi-card:hover{border-color:var(--dsw-alias-border-l3,rgba(31,35,41,.2));box-shadow:var(--dsw-elevation-soft,0 8px 24px rgba(15,23,42,.08));transform:translateY(-1px)}
.dssi-card-media{position:relative;display:block;width:min(100%,calc(var(--dssi-card-media-h) * var(--dssi-ar,1.6)));height:auto;margin-inline:auto;padding:0;overflow:hidden;aspect-ratio:var(--dssi-ar,1.6);border:0;background:var(--dsw-alias-bg-layer-2,#f4f5f7);cursor:zoom-in}
.dssi-card--portrait{display:grid;grid-template-columns:auto minmax(0,1fr);align-items:start}
.dssi-card--portrait .dssi-card-media{width:calc(var(--dssi-card-media-h) * var(--dssi-ar,.5));height:var(--dssi-card-media-h);margin:0;aspect-ratio:auto}
.dssi-card--portrait .dssi-card-body{padding:10px 12px 12px}
.dssi-card--portrait .dssi-card-title{display:-webkit-box;overflow:hidden;white-space:normal;-webkit-line-clamp:2;-webkit-box-orient:vertical}
.dssi-card--portrait .dssi-card-caption{-webkit-line-clamp:4}
.dssi-card--portrait .dssi-select-mark{top:auto;bottom:8px}
.dssi-card-img{display:block;width:100%;height:100%;object-fit:contain;padding:6px}
.dssi-badge{position:absolute;top:8px;left:8px;z-index:1;max-width:calc(100% - 16px);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:2px 8px;border-radius:999px;font-size:11px;line-height:1.6;font-weight:500;color:#fff;background:rgba(15,23,42,.62);backdrop-filter:blur(6px)}
.dssi-badge--shown{background:rgba(15,23,42,.62)}
.dssi-card-body{display:flex;flex-direction:column;gap:6px;padding:11px 13px 13px}
.dssi-card-title{font-size:13px;line-height:1.45;font-weight:600;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;word-break:break-word}
.dssi-card-caption{font-size:12px;line-height:1.55;color:var(--dsw-alias-label-secondary,#646a73);overflow:hidden;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;word-break:break-word}
.dssi-card-meta{display:flex;flex-wrap:wrap;align-items:center;gap:4px 10px;font-size:11px;line-height:1.5;color:var(--dsw-alias-label-tertiary,#8a9099)}
.dssi-card-turn{flex:none;font-weight:500;color:var(--dsw-alias-label-secondary,#646a73)}
.dssi-card-path{min-width:0;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:var(--dsw-font-mono,ui-monospace,SFMono-Regular,Menlo,monospace)}
.dssi-latest{position:sticky;bottom:18px;display:block;margin:20px auto 0;appearance:none;border:1px solid var(--dsw-alias-border-l2,rgba(31,35,41,.14));background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-secondary,#646a73);border-radius:999px;padding:6px 14px;font:inherit;font-size:12px;cursor:pointer;box-shadow:var(--dsw-elevation-soft,0 8px 24px rgba(15,23,42,.1))}
.dssi-latest:hover{color:var(--dsw-alias-label-primary,#1f2329)}
.dssi-empty{min-height:58vh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:48px 20px;text-align:center}
.dssi-empty-icon{display:flex;align-items:center;justify-content:center;width:72px;height:72px;margin-bottom:4px;border-radius:20px;color:var(--dsw-alias-label-tertiary,#8a9099);background:var(--dsw-alias-bg-layer-2,#f4f5f7)}
.dssi-empty-title{font-size:16px;font-weight:600}
.dssi-empty-body{max-width:460px;font-size:13px;line-height:1.65;color:var(--dsw-alias-label-secondary,#646a73)}
.dssi-empty-tip{max-width:460px;font-size:12px;line-height:1.6;color:var(--dsw-alias-label-tertiary,#8a9099)}
.dssi-spinner{display:inline-block;width:12px;height:12px;flex:none;border:2px solid var(--dsw-alias-border-l3,rgba(31,35,41,.2));border-top-color:var(--dsw-alias-brand-primary,#4d6bfe);border-radius:50%;animation:dssi-spin .8s linear infinite}
.dssi-loading{display:inline-flex;align-items:center;gap:8px;font-size:12px;color:var(--dsw-alias-label-tertiary,#8a9099)}
.dssi-image-loading,.dssi-image-error{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;gap:8px}
.dssi-image-error{flex-direction:column;font-size:12px;color:var(--dsw-alias-label-tertiary,#8a9099)}
.dssi-link-button{appearance:none;border:0;padding:0;background:none;color:var(--dsw-alias-brand-primary,#4d6bfe);font:inherit;font-size:12px;cursor:pointer;text-decoration:underline;text-underline-offset:2px}
.dssi-tool{width:min(620px,100%);margin:2px 0 4px;overflow:hidden;border:1px solid var(--dsw-alias-border-l2,rgba(31,35,41,.12));border-radius:var(--dsw-radius-lg,12px);background:var(--dsw-alias-bg-layer-1,#fff)}
.dssi-tool--pending{display:flex;align-items:center;gap:8px;padding:9px 12px;font-size:12px;color:var(--dsw-alias-label-secondary,#646a73)}
.dssi-tool-pending-label{line-height:1.5}
.dssi-tool--error{border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary,#d92d20) 30%,transparent)}
.dssi-tool-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:9px 12px;border-bottom:1px solid var(--dsw-alias-border-l2,rgba(31,35,41,.1));font-size:12px;line-height:1.5}
.dssi-tool-title{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600;color:var(--dsw-alias-label-primary,#1f2329)}
.dssi-tool-state{flex:none;color:var(--dsw-alias-label-tertiary,#8a9099);font-size:11px}
.dssi-tool-media{display:block;width:100%;max-height:240px;margin:0;padding:0;overflow:hidden;border:0;background:var(--dsw-alias-bg-layer-2,#f4f5f7);cursor:zoom-in}
.dssi-tool-media img{display:block;width:100%;max-height:240px;object-fit:contain}
.dssi-tool-image-loading,.dssi-tool-image-error{display:flex;align-items:center;justify-content:center;min-height:120px;padding:20px;background:var(--dsw-alias-bg-layer-2,#f4f5f7)}
.dssi-tool-image-error{flex-direction:column;gap:6px;font-size:12px;color:var(--dsw-alias-label-tertiary,#8a9099)}
.dssi-tool-body{display:flex;flex-direction:column;gap:7px;padding:10px 12px 12px}
.dssi-tool-caption{font-size:13px;line-height:1.55;color:var(--dsw-alias-label-primary,#1f2329);word-break:break-word}
.dssi-tool-meta{display:flex;flex-wrap:wrap;align-items:center;gap:4px 10px;font-size:11px;line-height:1.5;color:var(--dsw-alias-label-tertiary,#8a9099)}
.dssi-tool-path{min-width:0;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:var(--dsw-font-mono,ui-monospace,SFMono-Regular,Menlo,monospace)}
.dssi-tool-error{max-height:240px;overflow:auto;padding:10px 12px;font-size:12px;line-height:1.6;white-space:pre-wrap;color:var(--dsw-alias-state-error-primary,#d92d20)}
.dssi-lightbox{position:fixed;inset:0;z-index:100000;display:flex;align-items:center;justify-content:center;padding:24px;background:rgba(5,8,15,.8);backdrop-filter:blur(8px);animation:dssi-fade .12s ease}
.dssi-lb-content{display:flex;flex-direction:column;gap:14px;max-width:96vw;max-height:94vh;animation:dssi-rise .14s ease}
.dssi-lb-stage{display:flex;align-items:center;justify-content:center;max-width:96vw;max-height:78vh;overflow:hidden}
.dssi-lb-stage img{display:block;max-width:96vw;max-height:78vh;object-fit:contain;border-radius:8px;box-shadow:0 30px 90px rgba(0,0,0,.5);transition:transform .12s ease;user-select:none}
.dssi-lb-close{position:fixed;top:18px;right:18px;display:flex;align-items:center;justify-content:center;width:36px;height:36px;border:1px solid rgba(255,255,255,.24);border-radius:50%;background:rgba(255,255,255,.1);color:#fff;font-size:22px;line-height:1;cursor:pointer}
.dssi-lb-close:hover{background:rgba(255,255,255,.2)}
.dssi-lb-nav{position:fixed;top:50%;transform:translateY(-50%);display:flex;align-items:center;justify-content:center;width:44px;height:64px;border:1px solid rgba(255,255,255,.2);border-radius:10px;background:rgba(255,255,255,.08);color:#fff;font-size:34px;line-height:1;cursor:pointer}
.dssi-lb-nav:hover{background:rgba(255,255,255,.18)}
.dssi-lb-nav--prev{left:20px}
.dssi-lb-nav--next{right:20px}
.dssi-lb-bar{display:flex;align-items:flex-end;justify-content:space-between;gap:24px;min-width:0;color:#fff}
.dssi-lb-info{min-width:0;display:flex;flex-direction:column;gap:4px}
.dssi-lb-title{font-size:14px;font-weight:600;line-height:1.4;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dssi-lb-caption{font-size:12px;line-height:1.5;color:rgba(255,255,255,.82);max-height:4.5em;overflow-y:auto;white-space:pre-wrap;word-break:break-word}
.dssi-lb-meta{display:flex;flex-wrap:wrap;gap:4px 12px;font-size:11px;line-height:1.5;color:rgba(255,255,255,.62)}
.dssi-lb-path{min-width:0;max-width:420px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:var(--dsw-font-mono,ui-monospace,SFMono-Regular,Menlo,monospace)}
.dssi-lb-tools{display:flex;align-items:center;gap:6px;flex:none}
.dssi-lb-button{display:inline-flex;align-items:center;justify-content:center;min-width:32px;height:32px;padding:0 9px;border:1px solid rgba(255,255,255,.24);border-radius:8px;background:rgba(255,255,255,.1);color:#fff;font:inherit;font-size:12px;line-height:1;cursor:pointer;text-decoration:none}
.dssi-lb-button:hover{background:rgba(255,255,255,.2)}
.dssi-lb-button:disabled{opacity:.55;cursor:default}
.dssi-lb-copy.is-done{color:#9be7b0;border-color:rgba(155,231,176,.45)}
.dssi-lb-copy.is-error{color:#ffb4b4;border-color:rgba(255,180,180,.45)}
.dssi-lb-zoom{min-width:52px;font-variant-numeric:tabular-nums}
.dssi-lb-error{display:flex;flex-direction:column;align-items:center;gap:10px;color:rgba(255,255,255,.85);font-size:13px}
.dssi-root :focus-visible,.dssi-lightbox :focus-visible,.dssi-tool :focus-visible{outline:2px solid var(--dsw-focus-ring-color,#4d6bfe);outline-offset:2px}
@keyframes dssi-spin{to{transform:rotate(360deg)}}
@keyframes dssi-fade{from{opacity:0}to{opacity:1}}
@keyframes dssi-rise{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}

.dssi-header-actions{display:flex;align-items:center;justify-content:flex-end;flex-wrap:wrap;gap:8px;flex:none}
.dssi-count--muted{background:transparent;border-color:transparent;padding-left:0;color:var(--dsw-alias-label-tertiary,#8a9099)}
.dssi-button--primary{background:var(--dsw-alias-button-primary-fill,var(--dsw-alias-brand-primary,#4d6bfe));border-color:var(--dsw-alias-button-primary-fill,var(--dsw-alias-brand-primary,#4d6bfe));color:var(--dsw-alias-label-primary-foreground,#fff)}
.dssi-button--primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover,var(--dsw-alias-button-primary-fill,var(--dsw-alias-brand-primary,#4d6bfe)));opacity:.9}
.dssi-button--danger{color:var(--dsw-alias-state-error-primary,#d92d20);border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary,#d92d20) 32%,transparent)}
.dssi-card.is-selected{border-color:var(--dsw-alias-brand-primary,#4d6bfe);box-shadow:0 0 0 2px color-mix(in srgb,var(--dsw-alias-brand-primary,#4d6bfe) 22%,transparent)}
.dssi-select-mark{position:absolute;top:8px;right:8px;z-index:2;display:flex;align-items:center;justify-content:center;width:22px;height:22px;border:1.5px solid rgba(255,255,255,.9);border-radius:50%;background:rgba(15,23,42,.45);color:#fff;font-size:12px;font-weight:700;box-shadow:0 1px 4px rgba(0,0,0,.25)}
.dssi-select-mark.is-selected{background:var(--dsw-alias-button-primary-fill,var(--dsw-alias-brand-primary,#4d6bfe));border-color:var(--dsw-alias-label-primary-foreground,#fff);color:var(--dsw-alias-label-primary-foreground,#fff)}
.dssi-note-add{appearance:none;align-self:flex-start;border:0;padding:2px 0;background:none;color:var(--dsw-alias-label-tertiary,#8a9099);font:inherit;font-size:11px;line-height:1.5;cursor:pointer;text-align:left}
.dssi-note-add:hover{color:var(--dsw-alias-brand-primary,#4d6bfe)}
.dssi-card-note{display:flex;flex-direction:column;gap:3px;margin-top:2px;padding:7px 9px;border-left:2px solid var(--dsw-alias-brand-primary,#4d6bfe);border-radius:6px;background:var(--dsw-alias-bg-layer-2,#f4f5f7)}
.dssi-card-note-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
.dssi-card-note-label{font-size:10px;line-height:1.5;font-weight:600;color:var(--dsw-alias-label-tertiary,#8a9099)}
.dssi-card-note-text{font-size:11px;line-height:1.5;color:var(--dsw-alias-label-secondary,#646a73);overflow:hidden;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;white-space:pre-wrap;word-break:break-word}
.dssi-lb-note{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:3px;max-width:720px;font-size:11px;line-height:1.5;color:rgba(255,255,255,.8)}
.dssi-lb-note-label{font-weight:600;color:rgba(255,255,255,.9)}
.dssi-lb-note-text{min-width:0;max-width:520px;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;white-space:pre-wrap;word-break:break-word}
.dssi-lb-note-empty{color:rgba(255,255,255,.5)}
.dssi-lb-note-edit{height:26px;min-width:0;padding:0 8px;font-size:11px}
.dssi-banner{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:0 0 16px;padding:9px 12px;border:1px solid var(--dsw-alias-border-l2,rgba(31,35,41,.12));border-radius:8px;background:var(--dsw-alias-bg-layer-1,#fff);font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary,#646a73)}
.dssi-banner--error{border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary,#d92d20) 28%,transparent);color:var(--dsw-alias-state-error-primary,#d92d20);background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#d92d20) 5%,var(--dsw-alias-bg-layer-1,#fff))}
.dssi-compare-hint{display:flex;align-items:center;flex-wrap:wrap;gap:6px 12px;margin:0 0 16px;padding:8px 12px;border:1px dashed var(--dsw-alias-border-l3,rgba(31,35,41,.2));border-radius:8px;font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary,#646a73);background:var(--dsw-alias-bg-layer-1,#fff)}
.dssi-compare-hint-warn{color:var(--dsw-alias-state-warn-label,#b45309);font-weight:500}
.dssi-compare-bar{position:sticky;bottom:18px;z-index:6;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px 16px;margin-top:22px;padding:10px 12px;border:1px solid var(--dsw-alias-border-l2,rgba(31,35,41,.12));border-radius:10px;background:var(--dsw-alias-bg-layer-1,#fff);box-shadow:var(--dsw-elevation-soft,0 8px 24px rgba(15,23,42,.1))}
.dssi-compare-bar-count{font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary,#646a73)}
.dssi-compare-bar-actions{display:flex;align-items:center;gap:8px;margin-left:auto}
.dssi-note-modal{position:fixed;inset:0;z-index:100002;display:flex;align-items:center;justify-content:center;padding:24px;background:rgba(5,8,15,.58);backdrop-filter:blur(5px);animation:dssi-fade .1s ease}
.dssi-note-panel{position:relative;display:flex;flex-direction:column;gap:10px;width:min(560px,100%);max-height:86vh;overflow:auto;padding:20px;border:1px solid var(--dsw-alias-border-l2,rgba(31,35,41,.12));border-radius:var(--dsw-radius-lg,12px);background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#1f2329);box-shadow:var(--dsw-elevation-prominent,0 24px 80px rgba(15,23,42,.28));animation:dssi-rise .12s ease}
.dssi-cleanup-action{flex:none;font-size:12px;white-space:nowrap}
.dssi-cleanup-panel{width:min(600px,100%)}
.dssi-cleanup-body{display:flex;flex-direction:column;gap:10px;min-width:0}
.dssi-cleanup-body--embedded{padding:14px;border:1px solid var(--dsw-alias-border-l2,rgba(31,35,41,.12));border-radius:10px;background:var(--dsw-alias-bg-layer-1,#fff)}
.dssi-cleanup-groups{display:flex;flex-direction:column;gap:10px;min-width:0}
.dssi-cleanup-group{display:flex;flex-direction:column;min-width:0;border:1px solid var(--dsw-alias-border-l2,rgba(31,35,41,.12));border-radius:9px;background:var(--dsw-alias-bg-layer-1,#fff);overflow:hidden}
.dssi-cleanup-group-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding:10px 12px;background:var(--dsw-alias-bg-layer-2,#f4f5f7);border-bottom:1px solid var(--dsw-alias-border-l2,rgba(31,35,41,.1))}
.dssi-cleanup-group-copy{display:flex;flex-direction:column;gap:3px;min-width:0}
.dssi-cleanup-group-title{font-size:13px;line-height:1.4;font-weight:600;color:var(--dsw-alias-label-primary,#1f2329)}
.dssi-cleanup-group-meta{font-size:11px;line-height:1.45;color:var(--dsw-alias-label-secondary,#646a73)}
.dssi-cleanup-group-action{flex:none;font-size:12px;padding:5px 9px}
.dssi-cleanup-group-body{padding:8px 10px 10px;min-width:0}
.dssi-cleanup-group-toolbar{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding:2px 2px 7px}
.dssi-cleanup-select-all{display:inline-flex;align-items:center;gap:6px;font-size:12px;line-height:1.4;color:var(--dsw-alias-label-secondary,#646a73);cursor:pointer;user-select:none}
.dssi-cleanup-select-all input,.dssi-cleanup-session input{accent-color:var(--dsw-alias-brand-primary,#4d6bfe);margin:0}
.dssi-cleanup-group-hint{font-size:11px;line-height:1.45;color:var(--dsw-alias-label-tertiary,#8a9099)}
.dssi-cleanup-session-list{display:flex;flex-direction:column;gap:2px;max-height:250px;overflow:auto;overscroll-behavior:contain}
.dssi-cleanup-session{display:grid;grid-template-columns:auto minmax(0,1fr) auto;align-items:center;gap:9px;padding:7px 8px;border:1px solid transparent;border-radius:7px;cursor:pointer;content-visibility:auto;contain-intrinsic-size:auto 58px}
.dssi-cleanup-session:hover{background:var(--dsw-alias-bg-layer-2,#f4f5f7)}
.dssi-cleanup-session.is-selected{background:color-mix(in srgb,var(--dsw-alias-brand-primary,#4d6bfe) 8%,transparent);border-color:color-mix(in srgb,var(--dsw-alias-brand-primary,#4d6bfe) 22%,transparent)}
.dssi-cleanup-session-copy{display:flex;flex-direction:column;gap:2px;min-width:0}
.dssi-cleanup-session-title{font-size:12px;line-height:1.4;color:var(--dsw-alias-label-primary,#1f2329);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dssi-cleanup-session-meta{font-size:10.5px;line-height:1.35;color:var(--dsw-alias-label-tertiary,#8a9099);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dssi-cleanup-session-size{font-size:11px;line-height:1.4;color:var(--dsw-alias-label-secondary,#646a73);white-space:nowrap}
.dssi-cleanup-group-empty{padding:10px 12px;font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary,#646a73)}
.dssi-cleanup-confirm{display:flex;flex-direction:column;gap:8px;padding:10px 12px;border:1px solid color-mix(in srgb,var(--dsw-alias-state-warn-primary,#d97706) 30%,transparent);border-radius:8px;background:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#d97706) 7%,transparent)}
.dssi-cleanup-confirm-text{font-size:12px;line-height:1.55;color:var(--dsw-alias-label-secondary,#646a73)}
.dssi-cleanup-no-selection{font-size:11px;line-height:1.5;color:var(--dsw-alias-label-tertiary,#8a9099)}
.dssi-cleanup-selected{font-size:11px;line-height:1.5;color:var(--dsw-alias-label-secondary,#646a73);text-align:right}
@media (max-width:560px){.dssi-cleanup-session{grid-template-columns:auto minmax(0,1fr)}.dssi-cleanup-session-size{grid-column:2;font-size:10.5px}}
.dssi-cleanup-error-block{display:flex;flex-direction:column;align-items:flex-start;gap:8px;padding:10px 12px;border:1px solid color-mix(in srgb,var(--dsw-alias-state-error-primary,#d92d20) 28%,transparent);border-radius:8px;background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#d92d20) 5%,var(--dsw-alias-bg-layer-1,#fff))}
.dssi-cleanup-description{margin:0;font-size:12px;line-height:1.6;color:var(--dsw-alias-label-secondary,#646a73)}
.dssi-cleanup-legacy{margin:0;font-size:11px;line-height:1.55;color:var(--dsw-alias-label-tertiary,#8a9099)}
.dssi-cleanup-state{display:flex;align-items:center;justify-content:center;min-height:64px}
.dssi-cleanup-summary{display:flex;flex-direction:column;border:1px solid var(--dsw-alias-border-l2,rgba(31,35,41,.12));border-radius:8px;background:var(--dsw-alias-bg-layer-2,#f4f5f7);padding:0 12px}
.dssi-cleanup-row{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;padding:9px 0;border-bottom:1px solid var(--dsw-alias-border-l2,rgba(31,35,41,.1));font-size:12px;line-height:1.5}
.dssi-cleanup-row span:last-child{text-align:right;color:var(--dsw-alias-label-secondary,#646a73)}
.dssi-cleanup-total{padding:9px 0;font-size:12px;line-height:1.5;font-weight:600}
.dssi-cleanup-none,.dssi-cleanup-note,.dssi-cleanup-error{font-size:12px;line-height:1.55;color:var(--dsw-alias-label-secondary,#646a73)}
.dssi-cleanup-warning{display:flex;flex-direction:column;gap:3px;padding:9px 11px;border-left:3px solid var(--dsw-alias-state-warn-primary,#d97706);border-radius:6px;background:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#d97706) 8%,transparent);font-size:12px;line-height:1.55;color:var(--dsw-alias-label-secondary,#646a73)}
.dssi-cleanup-result{display:flex;flex-direction:column;gap:4px;padding:10px 12px;border-radius:8px;background:var(--dsw-alias-bg-layer-2,#f4f5f7);font-size:12px;line-height:1.55;color:var(--dsw-alias-label-secondary,#646a73)}
.dssi-cleanup-result-title{font-weight:600;color:var(--dsw-alias-label-primary,#1f2329)}
.dssi-cleanup-error{color:var(--dsw-alias-state-error-primary,#d92d20)}
.dssi-settings-section{display:flex;flex-direction:column;gap:10px;max-width:720px;padding:4px 0}
.dssi-settings-title{margin:0;font-size:18px;line-height:1.35;font-weight:650;color:var(--dsw-alias-label-primary,#1f2329)}
.dssi-settings-text{margin:0;font-size:13px;line-height:1.65;color:var(--dsw-alias-label-secondary,#646a73)}
.dssi-settings-note{margin:0;font-size:11px;line-height:1.55;color:var(--dsw-alias-label-tertiary,#8a9099)}
.dssi-settings-actions{display:flex;align-items:center;gap:8px;margin-top:2px}
.dssi-note-panel-head{padding-right:28px}
.dssi-note-panel-title{font-size:16px;line-height:1.4;font-weight:650}
.dssi-note-panel-subject{margin-top:3px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px;line-height:1.5;color:var(--dsw-alias-label-tertiary,#8a9099)}
.dssi-note-close{position:absolute;top:12px;right:12px;display:flex;align-items:center;justify-content:center;width:28px;height:28px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-tertiary,#8a9099);font-size:20px;line-height:1;cursor:pointer}
.dssi-note-close:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(31,35,41,.06));color:var(--dsw-alias-label-primary,#1f2329)}
.dssi-note-textarea{width:100%;min-height:136px;max-height:44vh;resize:vertical;padding:10px 12px;border:1px solid var(--dsw-alias-border-l2,rgba(31,35,41,.14));border-radius:8px;background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-primary,#1f2329);font:inherit;font-size:13px;line-height:1.6;outline:none;box-sizing:border-box}
.dssi-note-textarea:focus{border-color:var(--dsw-alias-brand-primary,#4d6bfe);box-shadow:0 0 0 3px color-mix(in srgb,var(--dsw-alias-brand-primary,#4d6bfe) 16%,transparent)}
.dssi-note-textarea:read-only{opacity:.7;cursor:default}
.dssi-note-status{display:flex;align-items:center;justify-content:space-between;gap:10px;font-size:11px;line-height:1.5;color:var(--dsw-alias-label-tertiary,#8a9099)}
.dssi-note-service{color:var(--dsw-alias-state-warn-label,#b45309)}
.dssi-note-count{font-variant-numeric:tabular-nums;flex:none}
.dssi-note-error{font-size:12px;line-height:1.5;color:var(--dsw-alias-state-error-primary,#d92d20)}
.dssi-note-actions{display:flex;align-items:center;flex-wrap:wrap;gap:8px}
.dssi-note-actions-spacer{flex:1 1 12px}
.dssi-compare{position:fixed;inset:0;z-index:100000;display:flex;align-items:center;justify-content:center;padding:24px;background:rgba(5,8,15,.93);backdrop-filter:blur(8px);animation:dssi-fade .12s ease}
.dssi-compare-content{display:flex;flex-direction:column;gap:14px;width:min(1420px,100%);max-height:94vh;min-height:0;animation:dssi-rise .14s ease}
.dssi-compare-head{display:flex;align-items:center;gap:16px;flex-wrap:wrap;color:#fff;flex:none}
.dssi-compare-heading{min-width:0;display:flex;flex-direction:column;gap:2px}
.dssi-compare-title{font-size:16px;line-height:1.4;font-weight:650}
.dssi-compare-subtitle{font-size:11px;line-height:1.5;color:rgba(255,255,255,.6)}
.dssi-compare-modes{display:flex;align-items:center;gap:2px;margin-left:auto;padding:2px;border:1px solid rgba(255,255,255,.2);border-radius:8px;background:rgba(255,255,255,.06)}
.dssi-compare-mode{appearance:none;border:0;border-radius:6px;padding:5px 10px;background:transparent;color:rgba(255,255,255,.72);font:inherit;font-size:11px;line-height:1.4;cursor:pointer}
.dssi-compare-mode:hover{color:#fff}
.dssi-compare-mode.is-active{background:rgba(255,255,255,.18);color:#fff}
.dssi-compare-close{position:static;flex:none;width:32px;height:32px;font-size:20px}
.dssi-compare-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px;overflow-y:auto;min-height:0;padding-right:2px;align-content:start}
.dssi-compare-grid--1{grid-template-columns:minmax(0,1fr)}
.dssi-compare-panel{display:flex;flex-direction:column;min-width:0;gap:8px;padding:12px;border:1px solid rgba(255,255,255,.12);border-radius:12px;background:rgba(255,255,255,.06);color:#fff}
.dssi-compare-panel-head{display:flex;align-items:center;justify-content:space-between;gap:10px;min-width:0}
.dssi-compare-panel .dssi-badge{position:static;flex:none;max-width:42%;background:rgba(255,255,255,.14);color:rgba(255,255,255,.86);backdrop-filter:none}
.dssi-compare-panel .dssi-badge--shown{background:rgba(255,255,255,.14);color:rgba(255,255,255,.86)}
.dssi-compare-panel-title{display:flex;align-items:center;gap:8px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;line-height:1.5;font-weight:600}
.dssi-compare-index{display:inline-flex;align-items:center;justify-content:center;flex:none;width:18px;height:18px;border-radius:50%;background:rgba(255,255,255,.14);font-size:10px;color:rgba(255,255,255,.8)}
.dssi-compare-panel-media{display:flex;align-items:center;justify-content:center;height:min(42vh,480px);min-height:120px;overflow:hidden;border-radius:8px;background:rgba(0,0,0,.24)}
.dssi-compare-grid--3 .dssi-compare-panel-media,.dssi-compare-grid--4 .dssi-compare-panel-media{height:min(31vh,340px)}
.dssi-compare-panel-media img{display:block;max-width:100%;max-height:100%;object-fit:contain}
.dssi-compare-caption{font-size:11px;line-height:1.5;color:rgba(255,255,255,.68);overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;white-space:pre-wrap;word-break:break-word}
.dssi-compare-turn{font-size:11px;line-height:1.5;color:rgba(255,255,255,.55)}
.dssi-compare-note{display:flex;flex-direction:column;gap:3px;padding:7px 9px;border-left:2px solid rgba(255,255,255,.35);border-radius:6px;background:rgba(255,255,255,.06);font-size:11px;line-height:1.5;color:rgba(255,255,255,.78)}
.dssi-compare-note-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
.dssi-compare-note-label{font-size:10px;font-weight:600;color:rgba(255,255,255,.5)}
.dssi-compare-note .dssi-link-button{color:rgba(255,255,255,.8);font-size:11px}
.dssi-compare-note-text{white-space:pre-wrap;word-break:break-word;overflow:hidden;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical}
.dssi-compare-note-empty{color:rgba(255,255,255,.42)}
.dssi-compare-error{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;min-height:120px;font-size:12px;color:rgba(255,255,255,.75)}
.dssi-slider-wrap{display:flex;flex-direction:column;gap:10px;min-height:0;overflow-y:auto}
.dssi-slider-stage{position:relative;flex:none;height:min(58vh,680px);min-height:200px;overflow:hidden;border:1px solid rgba(255,255,255,.12);border-radius:12px;background:rgba(0,0,0,.28)}
.dssi-slider-stage:focus-within{outline:2px solid var(--dsw-focus-ring-color,#818cf8);outline-offset:2px}
.dssi-slider-img{position:absolute;inset:0;display:block;width:100%;height:100%;object-fit:contain;pointer-events:none;user-select:none}
.dssi-slider-divider{position:absolute;top:0;bottom:0;left:var(--dssi-compare-pos,50%);z-index:3;width:2px;margin-left:-1px;background:rgba(255,255,255,.9);box-shadow:0 0 0 1px rgba(0,0,0,.2);pointer-events:none}
.dssi-slider-handle{position:absolute;top:50%;left:50%;display:flex;align-items:center;justify-content:center;width:34px;height:34px;border-radius:50%;background:#fff;color:#111827;font-size:14px;line-height:1;box-shadow:0 3px 14px rgba(0,0,0,.35);transform:translate(-50%,-50%)}
.dssi-slider-label{position:absolute;top:10px;z-index:2;max-width:44%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:3px 8px;border-radius:999px;background:rgba(0,0,0,.55);color:#fff;font-size:11px;line-height:1.5;pointer-events:none;backdrop-filter:blur(4px)}
.dssi-slider-label--first{left:10px}
.dssi-slider-label--second{right:10px}
.dssi-slider-range{position:absolute;inset:0;z-index:5;width:100%;height:100%;margin:0;opacity:0;cursor:ew-resize;appearance:none;background:transparent}
.dssi-slider-hint{display:flex;align-items:center;flex-wrap:wrap;gap:6px 12px;font-size:11px;line-height:1.5;color:rgba(255,255,255,.55)}
.dssi-slider-warning{color:rgba(255,196,120,.85)}
.dssi-slider-notes{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
.dssi-slider-error{position:absolute;inset:0;z-index:4;background:rgba(5,8,15,.5)}
.dssi-slider-retry{display:flex;align-items:center;gap:8px}
.dssi-slider-loading{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:rgba(255,255,255,.7)}


.dssi-tail{max-width:620px;margin-top:10px;overflow:hidden;border:1px solid var(--dsw-alias-border-l2,rgba(31,35,41,.12));border-radius:var(--dsw-radius-lg,12px);background:var(--dsw-alias-bg-layer-1,#fff)}
.dssi-tail-head{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:4px 10px;padding:6px 10px;border-bottom:1px solid var(--dsw-alias-border-l2,rgba(31,35,41,.1))}
.dssi-tail-label{font-size:12px;line-height:1.5;font-weight:600;color:var(--dsw-alias-label-primary,#1f2329)}
.dssi-tail-meta{display:flex;align-items:center;gap:10px;font-size:11px;line-height:1.5;color:var(--dsw-alias-label-tertiary,#8a9099)}
.dssi-tail-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(110px,1fr));gap:6px;padding:8px 10px 10px}
.dssi-tail-grid--single{grid-template-columns:minmax(0,1fr)}
.dssi-tail-item{display:flex;flex-direction:column;gap:4px;min-width:0;margin:0}
.dssi-tail-media{position:relative;display:flex;align-items:center;justify-content:center;width:100%;height:84px;overflow:hidden;padding:3px;border:1px solid var(--dsw-alias-border-l2,rgba(31,35,41,.08));border-radius:8px;background:var(--dsw-alias-bg-layer-2,#f4f5f7);cursor:zoom-in}
.dssi-tail-grid--single .dssi-tail-media{height:min(180px,26vh)}
.dssi-tail-media img{display:block;max-width:100%;max-height:100%;object-fit:contain;border-radius:4px}
.dssi-tail-caption{display:flex;flex-direction:column;gap:1px;min-width:0;font-size:10px;line-height:1.45;color:var(--dsw-alias-label-secondary,#646a73)}
.dssi-tail-title{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600;color:var(--dsw-alias-label-primary,#1f2329)}
.dssi-tail-text{overflow:hidden;display:-webkit-box;-webkit-line-clamp:1;-webkit-box-orient:vertical;white-space:pre-wrap;word-break:break-word}
.dssi-tail-loading,.dssi-tail-error{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;font-size:11px;color:var(--dsw-alias-label-tertiary,#8a9099)}


.dssi-inline{display:flex;flex-direction:column;gap:8px;max-width:640px;margin:4px 0 10px}
.dssi-inline-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:8px;align-items:start}
.dssi-inline-grid--single{grid-template-columns:minmax(0,1fr)}
.dssi-inline-tile{display:flex;flex-direction:column;gap:5px;min-width:0;margin:0;--dssi-media-h:260px}
.dssi-inline-tile--single{--dssi-media-h:360px}
.dssi-inline-media{position:relative;display:flex;align-items:center;justify-content:center;width:min(100%,calc(var(--dssi-media-h) * var(--dssi-ar,1.6)));height:auto;min-height:0;margin-inline:auto;aspect-ratio:var(--dssi-ar,1.6);overflow:hidden;border:1px solid var(--dsw-alias-border-l2,rgba(31,35,41,.12));border-radius:10px;background:var(--dsw-alias-bg-layer-2,#f4f5f7);cursor:zoom-in}
.dssi-inline-media img{display:block;width:100%;height:100%;max-width:none;max-height:none;object-fit:contain}
.dssi-inline-tile--portrait{display:grid;grid-template-columns:auto minmax(0,1fr);align-items:center;gap:10px}
.dssi-inline-tile--portrait .dssi-inline-media{width:calc(var(--dssi-media-h) * var(--dssi-ar,.5));max-width:100%;margin:0}
.dssi-inline-tile--portrait .dssi-inline-caption{gap:2px}
.dssi-inline-tile--portrait .dssi-inline-title{display:-webkit-box;overflow:hidden;white-space:normal;-webkit-line-clamp:2;-webkit-box-orient:vertical}
.dssi-inline-tile--portrait .dssi-inline-text{-webkit-line-clamp:4}
.dssi-inline-caption{display:flex;flex-direction:column;gap:1px;min-width:0;font-size:11px;line-height:1.45;color:var(--dsw-alias-label-secondary,#646a73)}
.dssi-inline-title{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600;color:var(--dsw-alias-label-primary,#1f2329)}
.dssi-inline-text{overflow:hidden;display:-webkit-box;-webkit-line-clamp:1;-webkit-box-orient:vertical;white-space:pre-wrap;word-break:break-word}
.dssi-inline-actions{display:flex;align-items:center;gap:10px;font-size:11px;line-height:1.5;color:var(--dsw-alias-label-tertiary,#8a9099)}
.dssi-inline-count{margin-right:auto}
.dssi-inline-loading,.dssi-inline-error{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;font-size:11px;color:var(--dsw-alias-label-tertiary,#8a9099)}

@media (max-width:640px){
  .dssi-inner{padding:18px 16px 72px}
  .dssi-header{flex-direction:column;gap:8px}
  .dssi-title{font-size:18px}
  .dssi-grid{grid-template-columns:1fr}
  .dssi-card{--dssi-card-media-h:200px}
  .dssi-lb-nav{display:none}
  .dssi-lb-bar{flex-direction:column;align-items:stretch;gap:12px}
  .dssi-lb-tools{justify-content:flex-end}
  .dssi-header-actions{width:100%;justify-content:flex-start}
  .dssi-compare{padding:12px}
  .dssi-compare-content{max-height:96vh}
  .dssi-compare-head{gap:10px}
  .dssi-compare-modes{order:3;width:100%;margin-left:0}
  .dssi-compare-close{position:fixed;top:12px;right:12px}
  .dssi-compare-grid{grid-template-columns:minmax(0,1fr)}
  .dssi-compare-panel-media,.dssi-compare-grid--3 .dssi-compare-panel-media,.dssi-compare-grid--4 .dssi-compare-panel-media{height:34vh}
  .dssi-slider-stage{height:48vh;min-height:180px}
  .dssi-slider-notes{grid-template-columns:minmax(0,1fr)}
  .dssi-compare-bar{flex-direction:column;align-items:stretch}
  .dssi-compare-bar-actions{justify-content:flex-end}
  .dssi-note-modal{padding:12px}
  .dssi-note-panel{padding:16px;max-height:92vh}
  .dssi-note-actions .dssi-button{flex:1 1 auto}
  .dssi-note-actions-spacer{display:none}
  .dssi-tail-grid{grid-template-columns:minmax(0,1fr)}
  .dssi-tail-grid--single .dssi-tail-media{height:160px}
  .dssi-inline-grid{grid-template-columns:minmax(0,1fr)}
  .dssi-inline-tile{--dssi-media-h:220px}
  .dssi-inline-tile--single{--dssi-media-h:300px}
}
@media (prefers-reduced-motion:reduce){
  .dssi-card,.dssi-lightbox,.dssi-lb-content,.dssi-spinner{animation:none;transition:none}
}
`

    let stylesInjected = false

    function ensureStyles() {
      if (stylesInjected || typeof document === 'undefined') return
      if (document.querySelector(`style[${STYLE_ATTR}]`) !== null) {
        stylesInjected = true
        return
      }
      const style = document.createElement('style')
      style.setAttribute(STYLE_ATTR, '')
      style.textContent = CSS
      document.head.appendChild(style)
      stylesInjected = true
    }

    // ── plugin ─────────────────────────────────────────────────────────────

    /** Required Client services. */
    const inject = ['slots', 'sessions', 'uiConversation', 'locale']

    function apply(ctx) {
      ensureStyles()
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-session-images: dictionaries')
      const t = ctx.locale.bind(NS)

      ctx.effect(
        () => ctx.uiConversation.events.register(createShowImageNodeDefinition()),
        'dsh-session-images: inline Chat image definition',
      )
      ctx.slots.inject('conversation.chat.node', () => ctx.slots.register({
        name: 'conversation.chat.node',
        key: SHOW_IMAGE_NODE_KIND,
        locale: NS,
        inject: (sessionId) => {
          const binding = ctx.sessions.binding(sessionId)
          if (binding === undefined) {
            throw new Error(`dsh-session-images: session "${sessionId}" is unavailable`)
          }
          return {
            eventSource: binding.eventSource,
            notesApi: {
              load: () => fetchNotes(sessionId),
              save: (attachmentId, text) => saveNote(sessionId, attachmentId, text),
            },
          }
        },
      }, ShowImageChatNode))

      ctx.slots.inject('conversation.view', () => ctx.slots.register({
        name: 'conversation.view',
        id: 'session-images',
        order: 20,
        locale: NS,
        label: () => t('view.label'),
        inject: (sessionId) => {
          const binding = ctx.sessions.binding(sessionId)
          if (binding === undefined) {
            throw new Error(`dsh-session-images: session "${sessionId}" is unavailable`)
          }
          const loadImage = (attachment) => ctx.uiConversation.imageUrl(sessionId, attachment)
          if (typeof ctx.uiConversation.peekImageUrl === 'function') {
            loadImage.peek = (attachment) => ctx.uiConversation.peekImageUrl(sessionId, attachment)
          }
          return {
            eventSource: binding.eventSource,
            loadImage,
            loadOlder: () => binding.session.loadOlder(),
            notesApi: {
              load: () => fetchNotes(sessionId),
              save: (attachmentId, text) => saveNote(sessionId, attachmentId, text),
            },
            sendToModel: async (text) => {
              const result = await binding.session.prompt([{ type: 'text', text }], 'queue')
              if (result === null || result === undefined || result.ok !== true) {
                throw new Error('prompt was not accepted')
              }
            },
          }
        },
      }, SessionImagesView))

      ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section',
        id: 'session-images-cleanup',
        order: 60,
        label: () => t('cleanup.nav'),
        locale: NS,
        inject: () => ({ t }),
      }, SettingsCleanupSection))

      ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
        name: 'settings.section.icon',
        id: 'session-images-cleanup',
        locale: NS,
      }, SettingsCleanupIcon))

    }

    return {
      inject,
      apply,
      __test: {
        collectImages, collectShadowedSeqs, collectImageShadowState, collectShownImagesForTurn, createShowImageNodeDefinition, showImageNodeData, parseShowMeta, normalizeAttachment, normalizeNotes, normalizeCleanupSummary, fetchNotes, noteMessage, copyImageToClipboard, MAX_NOTE_LENGTH, META_KIND,
      },
    }
  },
})
