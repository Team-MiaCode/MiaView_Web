# MiaView Web 播放器 SDK

MiaView Web 播放器 SDK 基于 [MiaCode](https://github.com/Team-MiaCode/MiaCode) 原生解析器与预览场景，通过 WebAssembly、Qt Quick、WebGL 2 与 WebAudio 在浏览器中运行，支持作为独立静态站部署或嵌入其他网站。

## 在线使用

| 入口 | 说明 | 在线地址 |
| --- | --- | --- |
| 播放器 SDK 接入站 | 在线试播示例谱面或本地谱面、切换难度与画幅、查阅完整 SDK 属性表 | [https://team-miacode.github.io/MiaView_Web/standalone-preview/examples/sdk-preview/index.html](https://team-miacode.github.io/MiaView_Web/standalone-preview/examples/sdk-preview/index.html) |
| 独立播放器 | 轻量独立谱面预览页，仅含播放与本地文件载入 | [https://team-miacode.github.io/MiaView_Web/feature/preview/](https://team-miacode.github.io/MiaView_Web/feature/preview/) |
| 完整版编辑器 | 含 Simai 编辑、时间轴、无理检测、封面制作与视频导出 | [https://team-miacode.github.io/MiaView_Web/feature/editor/](https://team-miacode.github.io/MiaView_Web/feature/editor/) |
| 主站预览 | `main` 分支稳定版在线预览 | [https://team-miacode.github.io/MiaView_Web/](https://team-miacode.github.io/MiaView_Web/) |
| 线上部署记录 | 查看各在线入口当前对应的提交号 | [https://team-miacode.github.io/MiaView_Web/deployment.json](https://team-miacode.github.io/MiaView_Web/deployment.json) |

在线页面仅在浏览器本地读取选择的谱面与媒体文件，不会上传到服务器。

## 接入演示站

接入页保留左侧「谱面与媒体」操作栏与右侧 `createPreview()` 播放器容器，并在页面下方提供完整的「SDK 属性名称与作用」参考表与可复制的最小接入示例。源码位于 [examples/sdk-preview/index.html](examples/sdk-preview/index.html)。

- **谱面载入**：点击「载入示例谱面」试播内置谱面，或打开本地 `maidata.txt` / 含谱面与媒体的文件夹；多工程目录支持切换谱面。
- **控制与替换**：支持切换 1–7 难度与 `1:1`（1080×1080）、`4:3`（1440×1080）、`16:9`（1920×1080）画幅，并可替换本地音乐、封面与 PV。
- **属性参考**：页面下方集中列出 35 项核心初始化/加载/控制属性、可折叠的 `setSettings()` 渲染属性表以及常用方法与事件。

![MiaView Web 播放器 SDK 接入站，左侧为谱面与媒体操作栏，右侧为播放器，下方为属性名称与作用表](.assets/sdk-preview-demo.png)

从 [SDK release 构建列表](https://github.com/Team-MiaCode/MiaView_Web/actions/workflows/web.yml)下载 `miaview-sdk-preview-demo`，解压后在输出目录运行本地测试服务：

```sh
python examples/sdk-preview/serve.py
```

服务启动后访问 `http://127.0.0.1:3031/`（同时兼容 `http://127.0.0.1:3031/examples/sdk-preview/index.html`）。部署到静态站点时，上传整个输出目录即可。

## 接入须知

从 [SDK release 构建列表](https://github.com/Team-MiaCode/MiaView_Web/actions/workflows/web.yml)选择 `standalone-preview` 对应提交的成功构建，下载 `miaview-preview-standalone`。取出同一版本的四个目录，放到宿主静态前缀下，例如 `public/miaview/`。

| 目录 | 内容 |
| --- | --- |
| `sdk/` | JavaScript 接入入口和 TypeScript 类型声明 |
| `renderer/` | iframe 页面、Qt JS/WASM、清单和音效 |
| `ui/` | 播放器界面、主题、字体和图标 |
| `services/` | 预览所需的共享资源服务 |

支持 HTTP、HTTPS、localhost 和局域网地址。静态服务应为 `.mjs` 返回 JavaScript MIME 类型，为 `.wasm` 返回 `application/wasm`。浏览器需要 WebAssembly、WebGL 2 和 WebAudio，播放音频通常由用户点击触发。跨域、混合内容与媒体编码权限遵循浏览器策略。

宿主和播放器推荐同源部署。跨域接入时，模块服务器需允许宿主来源读取，播放器页面需允许宿主嵌入，媒体服务器需允许播放器来源读取。需要登录态的素材由宿主获取后传 Blob，或使用签名 URL。纯静态接入使用 `diagnostics: false`。重新挂载或卸载时调用 `destroy()`。

再分发时保留 `renderer/` 内的 `LICENSE`、`LICENSE_SCOPE.md` 和 `THIRD_PARTY_NOTICES.md`，并核对运行时和素材的适用许可。

## 快速接入示例

```html
<div id="chart-preview" style="width: 100%; height: 520px"></div>

<script type="module">
  import { createPreview } from "/miaview/sdk/index.mjs";

  const player = createPreview(document.getElementById("chart-preview"), {
    layout: "fit",
    panelLayout: "fill",
    resolution: { width: 1080, height: 1080 },
    diagnostics: false,
  });

  const stop = player.on("playing", ({ elapsedMs }) => {
    console.log("播放位置（毫秒）", elapsedMs);
  });

  try {
    await player.ready;
    await player.load({
      maidata: { url: "/charts/demo/maidata.txt" },
      audio: "/charts/demo/track.mp3",
      cover: "/charts/demo/bg.jpg",
      video: "/charts/demo/bg.mp4",
      difficulty: 5,
    });
  } catch (error) {
    console.error(error.message);
  }

  window.addEventListener("pagehide", event => {
    if (event.persisted) return;
    stop();
    player.destroy();
  });
</script>
```

## SDK 属性名称与作用

### 1. `createPreview(container, options)`

| 属性名称 | 类型与默认值 | 作用 |
| --- | --- | --- |
| `resolution` | `{ width, height }`，默认 `1920 × 1080` | 设置初始画布尺寸，支持 16∶9 或 1∶1，单边最多 4096 像素。挂载后可通过 `setCanvasSize()` 切换画幅。 |
| `layout` | `"intrinsic" \| "fit"`，默认 `"intrinsic"` | 按画布比例计算高度，或填满宿主为容器指定的高度。 |
| `panelLayout` | `"proportional" \| "fill"`，默认 `"proportional"` | 让控制面板按 741∶865 比例显示，或填满 iframe。 |
| `controls` | `boolean`，默认 `true` | 显示内置播放面板。设为 `false` 时由宿主自己的按钮控制播放器。 |
| `theme` | `"dark" \| "light" \| "legacy" \| "legacy_light"`，默认 `"dark"` | 设置播放器初始主题；挂载后也可通过 `setTheme()` 切换。 |
| `maxFps` | `整数 ≥ 30 \| "unlimited"`，默认 `"unlimited"` | 限制渲染帧率，或跟随浏览器刷新节奏。 |
| `pvTimeoutMs` | `整数 ≥ 10000 \| "unlimited"`，默认 `30000` | 限制 PV 下载、完整性校验和首帧准备的时间（毫秒）。 |
| `timeoutMs` | `正数`，默认 `120000` | 设置启动和命令的基本超时（毫秒）；加载与切换难度会在其基础上叠加 `pvTimeoutMs`（`pvTimeoutMs: "unlimited"` 时不设加载命令超时）。 |
| `rendererUrl` | `string`，默认相对 `sdk/index.mjs` 解析为 `../renderer/index.html` | 指定播放器 iframe 的 HTTP(S) 地址。 |
| `preferencesKey` | `非空 string`，可选 | 以该键在播放器来源下的 `localStorage` 保存面板设置。 |
| `diagnostics` | `boolean`，默认 `true` | 控制初始化和播放诊断报告。纯静态部署应设为 `false`。 |
| `allow` | `string`，默认 `"autoplay; fullscreen"` | 配置 iframe 的权限策略。 |
| `sandbox` | `string`，默认 `"allow-scripts allow-same-origin"` | 配置 iframe 的沙箱能力。 |
| `audioContextOwner` | `"renderer" \| "opener"`，默认 `"renderer"` | 选择音频上下文归属。`"opener"` 用于同源的分离预览窗口。 |

### 2. `preview.load(chart)`

| 属性名称 | 类型与默认值 | 作用 |
| --- | --- | --- |
| `maidata` | `谱面正文 \| File / Blob \| UrlResource`，必填 | 提供谱面数据。普通字符串会按谱面正文解析，远程谱面请传 `{ url }`。 |
| `audio` | `URL \| File / Blob \| UrlResource`，可选 | 提供播放时的音乐。 |
| `cover` | `URL \| File / Blob \| UrlResource`，可选 | 提供封面或静态背景图。 |
| `video` | `URL \| File / Blob \| UrlResource`，可选 | 提供随谱面播放的 PV。 |
| `difficulty` | `1–7 整数 \| null`，可选 | 指定初始难度 ID；缺省按谱面默认难度加载。 |
| `filePath` | `string`，可选 | 提供谱面文件路径，用于识别所属目录与文档标识。 |

### 3. `UrlResource`（远程资源对象，用于 `maidata` / `audio` / `cover` / `video`）

| 属性名称 | 类型与默认值 | 作用 |
| --- | --- | --- |
| `url` | `string`，必填 | 资源 HTTP(S) 地址，不可包含内嵌凭据。 |
| `contentType` | `string`，可选 | 显式指定资源 MIME 类型。 |
| `byteSize` | `正整数`，可选 | 远程资源字节长度，须与 `sha256` 同时传入以启用完整性校验。 |
| `sha256` | `64 位十六进制 string`，可选 | 远程资源 SHA-256 摘要，须与 `byteSize` 同时传入。 |

### 4. `preview.setResources()` / `setPlayback()` / `setMediaSettings()` / `setPerformance()`

| 属性名称 | 类型与默认值 | 作用 |
| --- | --- | --- |
| `audio` | `URL \| File / Blob \| UrlResource \| null`，可选 | `setResources()` 字段，动态替换当前音乐；传 `null` 可移除音乐。 |
| `cover` | `URL \| File / Blob \| UrlResource \| null`，可选 | `setResources()` 字段，动态替换封面或背景图；传 `null` 可移除封面。 |
| `video` | `URL \| File / Blob \| UrlResource \| null`，可选 | `setResources()` 字段，动态替换当前 PV；传 `null` 可移除 PV。 |
| `rate` | `0.25–2 数值`，默认 `1` | `setPlayback()` 字段，设置播放倍速。 |
| `rangePlaybackEnabled` | `boolean`，默认 `false` | `setPlayback()` 字段，启用或关闭区间循环播放。 |
| `exportStartSeconds` | `非负数（秒）`，默认 `0` | `setPlayback()` 字段，区间播放起始时间。 |
| `exportEndSeconds` | `非负数（秒）`，默认 `0` | `setPlayback()` 字段，区间播放结束时间；启用区间播放时须大于起始时间且不超过谱面时长。 |
| `hidePv` | `boolean`，默认 `false` | `setMediaSettings()` 字段，控制是否隐藏 PV 背景。 |
| `canvasFrameRateMode` | `0 \| 1 \| 2 \| 3`，默认 `1` | `setPerformance()` 字段，画布帧率档位（`0`=30、`1`=60、`2`=120、`3`=不限）。 |
| `stageMediaFrameRateMode` | `0 \| 1 \| 2 \| 3`，默认 `1` | `setPerformance()` 字段，舞台媒体帧率档位（`0`=30、`1`=60、`2`=120、`3`=不限）。 |
| `videoDecodePrefersSoftware` | `boolean`，默认 `false` | `setPerformance()` 字段，是否优先使用软件解码 PV。 |

### 5. `preview.setSettings()` 常用显示与渲染属性及实例方法

| 类别 | 常用属性 / 接口 | 说明 |
| --- | --- | --- |
| 显示与渲染（`setSettings`） | `previewMode`、`noteSkin`、`tapFlowSpeed`、`touchFlowSpeed`、`outerBrightness`、`innerBrightness`、`fireworkBrightness`、`fireworkStyle`、`earlierSlideOnTop`、`layoutSquareScale`、`scaleMode`、`smoothBrightness`、`showTimestamp`、`showChartInfoHud`、`showObjectStatsHud`、`showDebugInfo`、`centerDisplay`、`outlineIndex`、`tapJudgeTextDistance`、`skinJudgeEffectIndex`、`judgeEffectTap` / `Slide` / `Break` / `Touch`、`showSlideTracks`、`showJudgeMarkers`、`showTouchTrail`、`skinDirectoryName`、`customOutlineFileName`、`hudFontPaths` | 对应渲染模式、皮肤、流速、背景亮度、烟花、HUD 显隐、判定线与自定义素材路径；详见接入页折叠表格。 |
| 实例方法 | `ready`、`load()`、`selectDifficulty(id)`、`play()`、`pause()`、`restart()`、`seek(second)`、`setCanvasSize({ width, height })`、`setResources()`、`setSettings()`、`setTheme()`、`setPlayback()`、`setMediaSettings()`、`setPerformance()`、`getState()`、`on(type, listener)`、`destroy()` | 控制加载、播放、画幅、参数更新与销毁。 |
| 实例事件 | `ready`、`progress`、`loaded`、`playing`、`paused`、`ended`、`seeked`、`timeupdate`、`settingsChanged`、`playbackChanged`、`error`、`performance` | 订阅初始化、加载进度、播放状态、时间推进与性能采样。 |

## 开发与构建

[`sdk-source.json`](sdk-source.json) 记录 SDK 发布使用的源码提交。[构建流程](.github/workflows/web.yml)检出该提交，验证运行时并生成独立预览包和测试站。在线接入站与完整编辑器共用同批发布的运行资源。共享 SDK 和编辑器的开发工作见 [`feature/web-editor-migration`](https://github.com/Team-MiaCode/MiaView_Web/tree/feature/web-editor-migration)。

修改接入页后，使用解压的 `miaview-preview-standalone` 重新生成本地测试站：

```sh
npm run build:sdk-preview-demo -- build-devtools/miaview-preview-standalone
cd build-devtools/sdk-preview-demo
python examples/sdk-preview/serve.py
```

完整 TypeScript 类型见 SDK 包中的 `sdk/index.d.mts`。另有[宿主接入说明](docs/PREVIEW_SDK_INTEGRATION_ZH.md)、[React 示例](examples/react-preview.jsx)与[网站资源适配器](examples/chart-website-adapter.mjs)。
