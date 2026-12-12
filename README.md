# dsh-session-images

让模型把截图、图表和页面快照直接展示在 DeepSeek Harness（DSH）会话里，并支持**图片备注**与**多图对比**：

- **对话中间的图片节点**：模型调用 `show_image` 后，图片作为 `conversation.chat.node` 出现在工具结果和最终回答之间，不折叠进过程区；同一 Turn 的多张图片自动排成网格，点击看大图。
- **按原始宽高比适配**：图片框按附件尺寸计算，不再把竖屏、方形、超宽和横屏图片统一塞进固定的 16:9 框；竖屏截图采用左图右文，避免两侧大面积留白。
- **记录所属轮次**：每张图片都保留它所在的对话 Turn，并在卡片、Lightbox 和对比面板里显示为「第 N 轮」。
- **自动跟随上下文清理**：compact/rewind 后不再在上下文里的图片会被自动清理；compact 时用户发送的图片和 `show_image` 展示的图片例外保留，`read_image`/工具读取的图片仍按上下文清理。rewind 不享受例外。
- **手动清理归档/已删除图片**：在「图片」视图或「设置 → 会话图片管理」里统计并清理已归档/已删除 Session 仍保留的 `show_image` 图片；两类 Session 分组展示、可分别整组清理，也可以勾选一个或多个具体 Session。清理需二次确认，保留其他 Session 仍在使用的共享附件。
- **会话顶部的「图片」视图**：一个真正的 `conversation.view`，显示本会话当前上下文中的图片，以及 compact 例外保留的用户/展示图片。
- **图片备注**：在对话节点、Lightbox、「图片」视图或对比面板里给任意图片写备注；备注持久化在会话旁，可编辑、删除，也可以一键发给模型。
- **多图对比**：选择 2–4 张图片，进入并排对比；两张图片时还可以使用「滑动」模式查看前后差异。
- **全屏 Lightbox**：缩放、上一张/下一张、键盘操作、复制图片和下载。

![会话图片视图（含备注与对比入口）](docs/gallery.png)

![图片备注编辑器](docs/note-editor.png)

![并排对比](docs/compare.png)

![对话中间的图片节点](docs/inline-node.png)

> 以上是组件预览（使用演示数据渲染），不是 DSH 窗口截图。另见[滑动对比](docs/compare-slider.png)和[对比选择](docs/compare-select.png)。

## 解决什么问题

模型可以跑命令截屏，但截图通常只落在工作区文件里；用户要么自己去文件夹翻，要么只能看到一段文件路径。DSH 自带的 `read_image` 是给**模型看**的，不是给**用户看**的，而且文本模型无法读取图片内容。

这个插件把「截屏给用户看」做成一条明确的能力链：

1. 模型用 `show_image` 提交一张图片和一个说明；
2. 图片被持久化为会话附件，并作为对话流中的图片节点展示；
3. 会话视图「图片」按时间汇总，用户点开看大图；
4. 用户可以在图片上写备注，甚至把备注直接发给模型；
5. 需要对前后改动时，选中 2–4 张图片进行并排或滑动对比。

## 安装

在插件目录使用 DSH 的插件命令安装到桌面版 profile：

```sh
dsh plugin --profile desktop add link:/absolute/path/to/dsh-session-images
```

发布到 npm 后也可以直接：

```sh
dsh plugin --profile desktop add dsh-session-images
# Web 版使用 --profile web
```

安装后 profile 会自动把 bundle 加进 `dsh.profile.bundles`。如果界面没有自动热加载，重启 DSH 或刷新页面即可。

> 备注使用一个 Host 侧 Fetch 路由。**新增/修改 Host 代码后需要重启 DSH 或重新加载插件**；只刷新页面只能更新客户端界面。

如果要发布到 npm，把 `package.json` 里的 `"private": true` 改为 `false`，再按 DSH 插件发布流程设置版本。

卸载：

```sh
dsh plugin --profile desktop remove dsh-session-images
```

## 使用

### 1. 让模型截屏

模型可以用任何能写出图片文件的工具。例如 Playwright：

```sh
npx playwright screenshot --viewport-size=1440,900 http://127.0.0.1:3000 screenshot.png
```

macOS 系统截屏：

```sh
screencapture -x screenshot.png
```

也可以使用 Chrome DevTools、Puppeteer、Playwright 脚本、测试框架的截图产物，或任何写出 PNG/JPEG/WebP/GIF 的命令。

### 2. 调用 `show_image`

模型调用：

```json
{
  "file_path": "screenshot.png",
  "caption": "首页截图：工作流统计、运行趋势和最近任务。",
  "title": "Orbit 控制台"
}
```

| 参数 | 必填 | 说明 |
| --- | --- | --- |
| `file_path` | 是 | PNG/JPEG/WebP/GIF 文件。相对路径按当前会话工作目录解析。 |
| `caption` | 否 | 图片下方的说明，建议使用用户当前语言。 |
| `title` | 否 | 图片卡片的短标题。 |

成功时模型只收到一段文字回执，不会收到图片像素。这样即使当前模型不支持图片输入，也能把图展示给用户。如果模型自己也需要看图片，再单独调用 `read_image`。

### 3. 给图片写备注

- 图片卡片底部：有备注时显示备注块和「编辑备注」；没有备注时显示「添加备注」。
- Lightbox 底部：显示「图片备注」，可直接添加/编辑。
- 对比面板：每张图片下方都能查看和编辑备注。
- 备注编辑器支持保存、删除（再次点击确认）、`Esc` 取消、`Cmd/Ctrl+Enter` 保存，以及**「保存并发送给模型」**。

**保存并发送给模型**会在当前会话里追加一条用户消息：

```text
图片备注（/workspace/screenshot.png）：
标题字号需要再大 2px，右侧边距略窄。
```

模型因此可以接着修改代码。备注先保存，再发送；发送失败不会丢备注。

备注按「会话 + 附件 ID」保存，同一张图片在卡片、Lightbox 和对比面板里看到的是同一条备注。备注范围：

- 单条最多 4000 字符；
- 每个会话最多 2000 条；
- 存放在 `$DSH_HOME/storages/session-images/notes/` 的会话旁文件中，不写入模型可见的 Session 日志；
- 因此不会自动进入会话导出/复制，也不会自动同步到其他机器。

### 4. 多图对比

1. 在图片视图右上角点击 **对比**；
2. 在卡片上选择 2–4 张图片（最多 4 张，超出时会有提示）；
3. 点击底部 **开始对比**。

对比支持两种模式：

| 模式 | 适用 | 说明 |
| --- | --- | --- |
| 滑动 | 恰好 2 张 | 拖动滑块查看左右/前后差异，适合改版前后同尺寸截图 |
| 并排 | 2–4 张 | 每张图独立面板，显示标题、说明和备注 |

- 选择顺序决定滑动模式的「前/后」：先选的是左侧/底层，后选的是右侧/上层。
- 两张图片尺寸不同会显示提示；滑动仍可用，但可能不是像素级对齐。
- 对比面板里的备注可以直接编辑，关闭对比后仍保留。
- `Esc` 关闭对比；`←` / `→` 在对比里不拦截，滑块的键盘方向键由 range 控件处理。

### 5. 用户看到的界面

**对话图片节点**：标题、图片、说明、尺寸和路径；同一 Turn 的多图网格；节点内可备注、对比，点击图片打开原图。

**会话视图**：会话顶部的 **图片** 标签页（和 Chat、Trajectory 并列）。内容按会话日志顺序排列：

| 标记 | 来源 |
| --- | --- |
| 模型展示 | `show_image` 的图片，带标题和说明 |
| 模型读取 | `read_image` 等工具结果中的图片 |
| 你发送的 | 用户消息里的图片附件 |
| 助手图片 | 助手消息里的图片块 |

点击任意卡片打开 Lightbox：

- `Esc` 关闭，`←` / `→` 切换；
- `+` / `-` 缩放，`0` 复位；
- 复制图片：优先把图片以 PNG 写入剪贴板；当前环境不支持图片剪贴板时退回复制图片地址；
- 下载原图（按附件原始文件名）；
- 点击遮罩或右上角关闭。

每张卡片的元信息里都会显示所属对话轮次（「第 N 轮」）；Lightbox 和对比面板也保留该轮次。

如果历史很长，图片视图会显示 **加载更早的图片**，只检查已加载的会话窗口。

## 让模型主动使用

`show_image` 的工具描述已经写明用途：

> Show an image file to the user. Use this after taking a screenshot or producing a visual result ... The image becomes a durable card in the chat and an entry in the Session Images view. You do not receive the image pixels; call read_image separately only when you need to inspect the image yourself.

实践中的提示方式：

- 「启动项目，截一张首页图给我看看。」
- 「改完这个页面后，把前后对比各截一张图展示出来。」
- 「用 `show_image` 把 `coverage/report.png` 展示给我。」
- 展示后给图片写备注，再点「保存并发送给模型」让它继续修。

对于对比图，让模型调用两次 `show_image`（改前、改后），然后在图片视图里选中两张进行对比。

## 工作方式

```text
show_image (Host)
  ├─ ctx.fs.resolve / stat / readBytes
  ├─ ctx.attachments.saveImage        持久化图片附件
  └─ tool/result
       ├─ content: 文字回执            （不进入模型上下文的像素）
       └─ meta:    attachment + caption + title + path
            ├─ conversation.chat.node key=session-image → 对话中间图片节点
            └─ Session 事件窗口 → conversation.view session-images → 图片视图

图片备注 (Host exact Fetch route)
  └─ GET/POST /api/session-images/notes
       └─ $DSH_HOME/storages/session-images/notes/<sha256(sessionId)>.json
            ├─ 卡片 / Lightbox / 对比面板读取
            └─ 「保存并发送给模型」→ session.prompt(...)

多图对比（纯 Client）
  └─ 选择 2–4 张 → ComparisonView
       ├─ 并排：ComparePanel[]
       └─ 滑动：两张图片 + clip-path + range 控制
```

- **Host 半**：`lib/index.js` 注册 `show_image` 和备注路由。`show_image` 复用会话的 `ctx.fs` 和 `ctx.attachments`，因此沙箱、大小限制、格式校验和持久化路径与 DSH 内置图片能力一致。备注路由是 owner-only 的 exact Fetch 路由，按会话哈希落盘，并串行化写操作。
- **Client 半**：`lib/client.js` 是标准的 `window.__ModuleLoader__.load` 客户端 bundle，注册：
  - `conversation.view` 的 `session-images` 视图（标签「图片」）；
  - `conversation.chat.node` key `session-image` 的对话图片节点。
- 图片 URL 通过 `ctx.uiConversation.imageUrl(sessionId, attachment)` 获取，复用会话鉴权的附件读取通路和缓存，不直接请求附件接口。
- 视图读取 `ctx.sessions.binding(sessionId).eventSource` 的已加载事件窗口；不额外打开历史流，也不写入会话。
- 对比和备注编辑器都是浏览器端状态；备注只在保存时写 Host 侧文件。

### 性能与大规模会话

- Host **不常驻图片字节**。janitor 只保存 attachment id、preview 文件名和生命周期判断所需的图片引用；图片内容只在客户端按需读取，或清理时直接删除文件。
- 启动时顺序扫描已存 Session 日志，**一次只解压一个日志**，并定期让出事件循环。扫描结果写入 `$DSH_HOME/storages/session-images/scan-cache.json`；下次启动只重新读取 `size` / `mtime` 变化的日志。缓存超过 48 MB 或约 40 万条引用时自动跳过，退回全量扫描。
- stored Session 只保留当前上下文和 compact 例外所需的 attachment/preview 引用；归档 Session 再额外保留仍存活的 `show_image` refs，供清理面板使用。已被 rewind 或按上下文清理的附件不再进入 retained 集合。
- 清理统计默认复用启动扫描，不会每次打开设置页都重扫全部日志；点「重新统计」或执行清理时才强制刷新。Session 日志被删除时，目录级存在性检查会触发一次重扫，以便把对应索引归入「已删除会话」。
- 客户端图片按视口懒加载，同一 `rootMargin` 共用一个 `IntersectionObserver`；每个会话快照的 Turn 图片索引只构建一次，所有 Chat 节点共享。备注请求会合并并发请求，并只缓存最近 8 个 Session。
- 图片 URL 的生命周期由 DSH 的 Session binding 缓存管理，插件不自行创建或长期持有 blob URL；离开 Session 后由 DSH 释放。
- 清理时按 Session 批量删除备注（一次 sidecar 读写），避免对上千张图片逐条重写 JSON。

## 兼容性

- 针对 **DSH 0.3.0-rc.1** 构建和验证，`engines.dsh` 为 `>=0.3.0-rc.1 <0.4.0-0`。
- 不再声明兼容 0.3.0-rc.1 之前的版本：inline 预览使用 `readImageRequest` 在 0.2.2-rc.5 之后改名的目标字段（`maxImageBytes` / `imageTargetBytes`）。
- 使用公开的 Slot / Service 接口：`conversation.view`、`conversation.chat.node`、`ctx.uiConversation`、`ctx.attachments`、`ctx.fs`、`ctx.workingDirectory`、`ctx.connection.fetch`、`ctx.systemPrompt`、`session/event`、`ctx.sessions`。
- 不修改 DSH 核心包，不做 monkey patch。
- DSH 0.3.0 移除了实验性的 rewind bundle；插件对非 compact 的 surface 替换（rewind 遗留会话、编辑工具结果等）仍按同一规则清理图片。
- 文本模型和图片模型都可以调用 `show_image`；`read_image` 的图片输入能力仍取决于模型路由。
- 备注路由需要 Host 侧 `connection` 服务（Web/Desktop 默认具备）；缺失时界面会显示「备注服务不可用」，但图片展示与对比仍可用。

## 开发与测试

```sh
cd dsh-session-images
node --test test/
```

单元测试覆盖：

- `show_image` 的参数校验、路径解析、附件持久化、错误映射、无扩展名签名识别；
- 图片元数据的窄化与版本校验；
- 从会话事件窗口折叠展示/读取/用户/助手图片，顺序、去重键和异常输入容错；
- PTC 嵌套 `tool/ptc-dispatch` 图片；
- 备注存储的增删改查、会话隔离、`__proto__` 键安全、损坏文件容错；
- 备注路由的 GET/POST、非法 ID、超长备注、数量上限、未知方法；
- `apply` 的备注路由注册形状。

浏览器 harness 覆盖：

- 卡片、Lightbox、图片加载、标记/来源/说明；
- 备注加载、编辑、保存、删除、保存并发送；
- 对比选择、滑动模式、并排模式、对比面板备注、关闭与退出；
- 无 console error。

## 已知限制

- **不会自动截图**：截图仍由模型运行 Playwright、系统截屏或其他工具完成；插件只负责展示、备注和对比。
- **只支持 PNG/JPEG/WebP/GIF**：与 DSH 附件能力一致，不支持 SVG/BMP/ICO。
- **图片必须能被会话文件系统访问**：工作区外的绝对路径能否读取取决于当前 `ctx.fs` 沙箱策略。
- **只在本地执行主机上运行**：`show_image` 没有声明工具的 `host` 模式，DSH 0.3.0 会让它只在本机执行；会话工具指向远程执行主机时，调用会以 `HOST_UNSUPPORTED` 失败。
- **图片视图只统计已加载的历史**：更早的图片需要先点「加载更早的图片」。
- **首次启动仍是冷扫描**：第一次运行或缓存失效时，启动时间与所有 Session 日志总大小成正比；1000 个会话的大日志可能需要数秒。之后依赖 `scan-cache.json`，通常只需读取变化的日志。
- **单会话图片特别多时不是完整虚拟列表**：Images 视图仍会为已加载图片创建 React/DOM 节点；图片字节按视口懒加载，并用 `content-visibility` 跳过离屏渲染，但没有做窗口化回收。几百到几千张的会话建议用「加载更早」分批查看。
- **模型不获得图片像素**：`show_image` 的结果是文字回执。如果模型需要理解图片内容，必须另外调用 `read_image`，且当前模型必须声明图片输入能力。
- **附件与源文件独立**：展示后源文件被移动或删除，不会影响已持久化的附件；但聊天里显示的路径可能失效。
- **图片视图也会列出 `read_image` 和用户图片**：它们用于会话级回看，不一定都带说明；只有 `show_image` 会带 `caption` / `title`。
- **不汇总 Markdown 图片链接和 `present` 文件卡片**：视图只收集会话事件里的图片附件；正文中的 `![alt](path)` 仍由 Chat 的 Markdown 渲染，`present` 的图片文件仍显示为交付卡片。
- **备注是会话旁文件，不是会话事件**：不会出现在模型上下文、会话导出、fork 继承或跨设备同步中；删除 `$DSH_HOME/storages/session-images/notes` 会丢失备注。
- **「保存并发送给模型」只发送文字**：消息里带图片路径，不重新附加图片；模型是否需要读图取决于其能力和会话历史。
- **对比滑动是视口级裁剪**：两张图尺寸不同时不会做像素级对齐；最多选择 4 张；选择顺序决定前/后。
- **备注数量/长度有上限**：单条 4000 字符，每会话 2000 条；超出会显示错误。

## English

**dsh-session-images** gives a DSH agent a first-class way to show pictures to the user, plus durable per-image notes and a multi-image comparison view. The model calls `show_image` with a local PNG/JPEG/WebP/GIF file, a caption, and an optional title. The Host stores the image as a durable session attachment and records the reference in tool-result metadata; the model receives only a short text receipt, so text-only models can present images they cannot inspect. The browser half renders an inline chat card, aggregates every image in the session into an **Images** conversation view, and adds:

- **Notes**: add/edit/delete a note on any image from a card, the lightbox, or a comparison panel; notes are stored in a session-scoped sidecar under `$DSH_HOME/storages/session-images/notes/` and can be sent to the model as a user message.
- **Comparison**: select 2–4 images for a side-by-side grid, or use a before/after slider for exactly two images; notes stay visible and editable in the comparison.
- **Copy**: copy the displayed image to the clipboard as PNG from the lightbox; if the environment has no image-clipboard support, the action falls back to copying the image path.

## License

MIT


## 对话中间的图片展示（inline Chat node）

`show_image` 不再只在过程区工具卡或回合末尾出现。插件注册了一个 Conversation Node Definition（kind `session-image`），把每张 `show_image` 图片作为**主对话流中的一行**，锚定在 `tool/result` 的位置：

- 位置在工具调用步骤和最终回答之间，**不再折叠进思维链/工具链**；
- `groupTree: 'turn'`，明确放在 Turn 流程里、过程披露之外；
- 560px 内的图片 + 标题/说明，点击打开 Lightbox；
- 末尾的 turn-tail 摘要卡已移除，避免同一张图在结尾重复出现。

![对话中间的图片节点](docs/inline-node.png)

### placement：card 还是 inline

`show_image` 新增 `placement` 参数：

| placement | 行为 |
|---|---|
| `card`（默认） | 在工具结果位置自动渲染一个 inline Chat node；图片固定在最终回答之前；不生成 inline Markdown，避免重复 |
| `inline` | 不渲染自动节点；生成显示尺寸预览并返回 Markdown，模型必须把它放在**最终回答的任意段落之间** |

`inline` 模式适合“模型认为这里需要展示图片”的正文内联场景。因为自动节点被抑制，模型如果忘记粘贴 Markdown，用户只会在「图片」视图看到这张图；这是精确位置与兜底之间的取舍。`card` 模式仍是可靠的默认值。

### 正文内联预览

`show_image` 在 `placement: "inline"` 时生成一张显示尺寸预览，写到工作区 `.dsh-session-images/inline/`，并返回：

```markdown
![caption](</absolute/path/.dsh-session-images/inline/<id>-960.jpg>)
```

预览按**长边**限制：`small` 480px、`medium` 960px、`large` 1440px，保持原始宽高比，并且不会放大小图。文件名带尺寸档位（如 `-960.jpg`），所以同一张图用不同 `size` 展示时不会互相覆盖，也能避开浏览器对旧预览的缓存。

模型如果希望图片出现在最终回答正文的段落之间，应把这段 Markdown 放在相关位置，而不是内联原始全尺寸图片。`inline` 模式不会自动渲染 Chat node；正文预览是图片的唯一展示面。compact 例外保留的 `show_image` 预览会保留；被 rewind 或按上下文清理的图片，其预览会随附件一起删除。

> DSH 原生 Markdown 图片预览按预览文件的分辨率显示，不会把 190px 宽的图放大。此前竖屏 1280×2832 截图在 `960×420` 的旧限制下会被压成 **190×420**，点开后就是一张很小的浮层。0.4.10 改为长边限制后，同样截图会生成 **434×960** 的预览；旧文件不会自动重建，重新调用一次 `show_image` 即可。

> 注意：如果工作区使用 dsh-recall 等快照/撤回插件，插件目录本身可能被快照回滚。建议把插件安装到工作区外，或把 `dsh-session-images/` 加入快照排除表。


## 图片生命周期：compact / rewind / 空间回收

图片是**模型上下文状态**，但 compact 有两个例外。生命周期按 shadow 原因区分：

- **compact（`compaction/summary` + compact checkpoint）**：被压掉的 **用户发送图片** 和 **`show_image` 展示图片** 保留；被压掉的 **`read_image`/工具读取图片**、assistant 图片和 PTC 读取图片按上下文清理。嵌套 compact 会沿 checkpoint 链继续保留例外图片；如果 checkpoint 后来被 rewind 掉，例外也随之失效。
- **rewind / 其他 surface replace**：没有例外，所有被替换掉的图片（用户、展示、读取、assistant）都清理。
- **`compaction/prune`**：只是把过长的工具结果替换成保留图片块的较小副本；原始行被 shadow，但替换行仍在当前表面，所以图片不会被误删。
- **客户端**：`collectImages`（「图片」视图）按上述规则决定显示哪些图片；对话图片卡片仍然只画当前表面，避免被替换的 Turn 重复出现。
- **Host 侧 janitor**：监听 `session/event`；normal append 增量加入 retained 集合，shadow 事件触发 reconcile。reconcile 计算 retained 与 stale：
  - 用户/展示图片在 live compact 例外中保留；
  - 读取图片和 rewind 图片不保留；
  - stale 图片的 durable attachment 会被删除；`show_image` 的备注与 inline 预览同时清理；
  - 任一已存 Session log 无法读取时停止附件删除（保守安全）。
- **跨 Session**：retained 集合是所有 Session 的并集，内容寻址的共享附件只要仍被任一活跃/compact 保留/归档 Session 使用就不会被删。
- **启动扫描**：Host 启动时对 stored Session 计算同样的 retained/stale；升级后第一次启动会按新策略清理旧的 stale 图片。旧版本已经删除的附件无法恢复。
- **没有按时间/数量的预览清理器**：预览是否保留完全由图片是否 retained 决定。
- **归档**：DSH 归档只是 Workspace 里的 `archivedSessionIds` 标记，Session 日志和附件不会立即删除。归档 Session 仍参与 retained/stale 扫描；取消归档后，仍保留的图片可以继续查看。
- **不可撤销**：rewind 和 compact 触发的自动清理会直接删除 durable attachment；用户发送的图片也会在 rewind 后清理。不要用 rewind 作为“暂时忽略图片”的手段。
- **升级说明**：0.6.0 首次启动会按新策略清理旧的 compact/rewind 遗留 stale 图片；此操作不可撤销。旧版本已经删除的附件无法恢复。

### 手动清理归档/已删除会话图片

有两个入口：**「图片」视图右上角**的 **「清理归档/已删除图片…」**，以及 **设置 →「会话图片管理」**（导航里也可直接进入）。设置页会直接嵌入统计和确认面板；图片视图则打开同一个面板的弹窗。两处都是先显示统计，二次确认后才会删除。

面板把两类 Session 分成两张卡片：

- **已归档 Session**：扫描归档日志中本插件 `show_image` 保存的图片。仍在打开/运行中的归档 Session 会跳过；与任何保留 Session 共享的附件、备注和预览不会误删。
- **已删除 Session**：依赖本插件维护的图片索引（`$DSH_HOME/storages/session-images/managed/`）。索引在 `show_image` 时写入，Host 启动时也会从现有 Session 日志回填；**升级前就已经丢失日志的 Session** 没有可安全识别的所有权信息，不会被这个入口处理。
- 每张卡片有独立的 **「清理已归档…」/「清理已删除…」** 按钮，只影响这一组；也可以勾选具体 Session（支持跨组多选），再点底部的 **「清理所选…」**。勾选后底部会显示会话数、图片数和预计大小。
- 统计只包含仍存活的 `show_image` 图片，包括 compact 例外保留的展示图片；已经被 rewind 或按上下文自动清理的图片不再列出。
- 首次打开设置页复用启动扫描；**「重新统计」** 会强制重新扫描。已经打开的面板不会因为文件变化自动刷新统计。
- 每行显示 Session 的第一条用户消息作为标题，并附短 ID、工作目录和创建时间，方便确认选中的是哪一次会话；旧索引没有标题时显示「未命名会话」。
- 清理前会弹出内嵌确认条，明确列出将清理的会话数、图片数和大小；确认后才发送删除请求。
- 手动清理会删除目标 `show_image` 图片的 durable attachment、对应备注和 inline 预览；不会删除用户发送、`read_image` 或其他生产者产生的图片（这些由上面的自动生命周期处理）。归档 Session 日志中仍保留的事件不会删除，只是对应附件会被移除。
- 部分清理时，未被选中的归档/已删除 Session 仍被视为所有权持有者，它们共享的附件不会被删掉。
- 已归档 Session 清理成功后会写入 `$DSH_HOME/storages/session-images/purged.json`，避免下次扫描又把同一批日志引用当成待清理图片。
- 扫描缓存保存在 `$DSH_HOME/storages/session-images/scan-cache.json`。它是可重建的加速层，删除后下次启动会自动全量扫描。
- 归档日志本身不会修改或删除。恢复已清理的归档 Session 时，原图片位置会显示为不可用；这是不可撤销操作，确认框会明确提示。
- 只清理 `show_image` 的附件；共享附件在仍被其他 Session 引用时继续保留，只移除本 Session 的索引和备注。
- PTC 嵌套调用产生的 `tool/ptc-dispatch` 图片不在这套附件清理范围内；这是沿用 janitor 的保守策略，避免删除仍被 live parent tool result 引用的图片。

Host 路由：`GET /api/session-images/cleanup` 返回分组统计和逐 Session 明细。`POST` 必须带 `{ "confirm": true }` 才执行；可选：

```json
{ "confirm": true, "groups": ["archived"] }
{ "confirm": true, "sessionIds": ["session-…", "session-…"] }
```

`groups` 只接受 `archived` / `deleted`；`sessionIds` 可跨组选择。两者同时出现时取交集。

`show_image` 的 `size` 支持 `small`（长边 480）、`medium`（长边 960）、`large`（长边 1440），保持宽高比；只影响 inline 预览，原图/附件不变。

> 清理依赖 Host 侧代码；新增/修改后需要重启 DSH。
