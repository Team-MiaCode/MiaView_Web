# MiaView Web Preview

本目录提供独立预览页面与预览 SDK，采用主项目的 ES modules、iframe SDK 和 Qt Quick/WASM 架构。入口为 `index.html`，选择谱面文件夹读取 `maidata.txt`、`track.*`、`bg.*` 与 PV；谱面集合通过文件夹列表切换。

也可单独打开谱面文件，通过“媒体”选择音乐、背景图和 PV。预览区包含进度条、播放控制和音符统计。播放控制栏的预览设置和音频设置按钮，在进度条上方打开半透明设置面板。

在本目录运行 `npm run dev` 后，打开[独立预览示例页](http://127.0.0.1:3030/index.html?demo=1)。页面载入内置谱面。静态部署时，在预览入口的 `index.html` 后加上 `?demo=1` 即可打开同一个示例。

## 运行与构建

在本目录执行，Node.js 22+：

```sh
npm ci
node scripts/initialize-source.mjs
node scripts/fetch-runtime.mjs https://team-miacode.github.io/MiaView_Web/feature/preview/renderer/
npm run check
npm run dev
```

未初始化 `vendor/MiaCode` 子模块时请使用 `npm run check` 校验运行时文件哈希与清单（无需子模块）；已初始化并锁定子模块时可改用 `npm run check:source` 做完整上游溯源校验。

工具链版本见 `native/toolchain.json`，Qt 安装脚本为 `scripts/install-qt.py`。若需从主仓库打包带纯预览原生运行时的独立产物，请在主仓库运行 `npm run build:native:preview`，再执行 `npm run sync:products -- --runtime --preview-runtime=build-devtools/preview-runtime`。本独立预览包仅保留 `npm run build:native`（未包含 `build:native:preview`），源码构建默认产出完整编辑器运行时；在独立包目录中使用轻量运行时请直接通过 `fetch-runtime.mjs` 拉取预编译产物（支持 `--output=<dir>` 写入指定目录）。预编译运行时按上游与 native 输入哈希核对；主仓库拒绝用 `runtime:fetch` 将 `preview` 运行时覆写到默认 `renderer/`。

## 嵌入网页

将同一发行产物的 `sdk/`、`renderer/`、`ui/` 和 `services/` 一起复制到宿主的静态前缀，例如 `/miaview/`。宿主通过 HTTP(S) 导入 `/miaview/sdk/index.mjs`，无需打包插件。静态服务器应使用 JavaScript 和 WebAssembly 的标准 MIME 类型；GitHub Pages 等不支持自定义 `.br` 侧车响应头的托管平台会回退为动态 gzip 或原始传输。跨域嵌入时，静态服务器需为 `sdk/*.mjs` 与相关模块配置 `Access-Control-Allow-Origin`，外部媒体服务器也需允许渲染器来源发起 `fetch` 与媒体读取。可直接部署 `miaview-sdk-preview-demo` 整个目录，访问根路径 `index.html` 或 `examples/sdk-preview/index.html`。页面左侧接收外部谱面、音乐、封面及 PV，右侧挂载同一份 SDK。React 组件和外部宿主适配器见仓库中的 `examples/react-preview.jsx` 与 `examples/chart-website-adapter.mjs`。

```html
<div id="preview" style="height:min(70dvh, 100vw * 865 / 741)"></div>
<script type="module">
  import { createPreview } from './sdk/index.mjs';
  const preview = createPreview(document.getElementById('preview'), { layout: 'fit', diagnostics: false });
  const stop = preview.on('playing', event => console.log(event.elapsedMs));
  await preview.ready;
  await preview.load({ maidata: '&title=Example\n&lv_5=12\n&inote_5=(120){4}1,2,3,4,E' });
  window.addEventListener('pagehide', event => {
    if (event.persisted) return;
    stop();
    preview.destroy();
  });
</script>
```

`controls` 默认为 `true`，在 iframe 中显示画面、统计、进度条、播放控制和设置覆盖层。设为 `false` 时由宿主组装控制区。`layout: "fit"` 让 iframe 填满容器。完整面板默认按 741∶865 布局。设置 `panelLayout: "fill"` 后，面板填满 iframe，宿主可分别指定容器宽度和高度。

| 接口 | 输入与结果 |
| --- | --- |
| `ready` | 渲染器、运行时和面板设置就绪后兑现。加载失败时拒绝 |
| `load()` | `maidata` 接受正文、File/Blob 或 `{ url }`。`audio`、`cover`、`video` 接受 File/Blob 或 HTTP(S) 资源。成功返回标题、难度和时长 |
| `setResources({ audio, cover, video })` | 在当前谱面中更新指定的媒体，传入 `null` 可清除对应资源 |
| `getDocument()` | 读取当前谱面、难度和用于宿主媒体解析的元数据 |
| `selectDifficulty(id)` | 使用加载结果中的难度 ID，成功后可用 `getState()` 读取当前难度 |
| `setCanvasSize({ width, height })` | 切换画布尺寸，返回应用后的分辨率 |
| `setSettings()`、`setPerformance()` | 更新皮肤、HUD、画面及性能选项 |
| `play()`、`pause()`、`seek(seconds)`、`restart()` | 操作当前谱面，返回预览状态。时间以秒计 |
| `on(type, listener)` | 返回取消订阅函数。`progress.progress` 取值 0 到 1。`loaded` 在当前谱面加载完成时返回 `ChartInfo`。`error` 提供错误代码和描述。`playing` 在实际开始播放时触发，`elapsedMs` 以毫秒计 |
| `destroy()` | 移除实例、释放订阅，等待中的调用随实例关闭而拒绝 |

连续调用 `load()` 时采用最新资源，先前请求以 `AbortError` 结束。媒体权限由宿主处理。需要登录的资源可由宿主获取为 Blob，再传给播放器。面板设置默认保留在实例内，传入 `preferencesKey` 可按渲染器来源和存储键持久化。自定义皮肤、判定线和字体资源保存在渲染器来源的素材库。

React 示例通过 `loadResources(chartId, signal)` 查询作品信息，把 `{ id, bgExt, hasVideo, difficulty }` 交给适配器，由适配器映射为 SDK 的四种资源。宿主可通过 `onPlaying(chartId, event)` 接收播放通知。

编辑、分析、封面合成和导出方法保留 SDK 的调用签名，纯预览发行产物会拒绝这些命令。宿主可处理 Promise 拒绝并保留播放、普通封面显示与媒体替换界面。
