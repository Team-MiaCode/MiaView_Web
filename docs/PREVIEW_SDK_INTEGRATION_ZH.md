# 接入 MiaCode Web 预览 SDK

本说明适用于当前共享源码分支，示例以宿主提供的谱面和媒体地址创建播放器。

## 下载与部署

在 [Web preview 构建列表](https://github.com/Team-MiaCode/MiaView_Web/actions/workflows/web.yml)选择目标分支对应提交的成功运行，下载 **`miaview-preview-static`**。解压后将下列四个完整目录放在网站同一个静态前缀，例如 Next.js 项目的 `public/miaview/`。

| 目录 | 用途 |
| --- | --- |
| `sdk/` | 对外入口 `index.mjs`、TypeScript 声明及 SDK 模块 |
| `renderer/` | iframe 入口、Qt JS/WASM、运行时清单、音效及运行资源 |
| `ui/` | 播放面板、设置组件、样式、字体及图标 |
| `services/` | 播放器使用的共享资源与设置服务 |

若构建产物过期，可对同一提交重新运行工作流，或按[源码构建说明](../README.md#从源码构建)构建完整编辑器与纯预览原生运行时（`npm run build:native` 与 `npm run build:native:preview`），再执行 `npm run sync:products -- --runtime --preview-runtime=build-devtools/preview-runtime` 与 `npm run build:preview-static`，从 `build-devtools/preview-static` 提取这四个目录。

部署时保留目录内的文件和相对路径，四个目录按同一版本一起更新。`.mjs` 使用 JavaScript MIME 类型，`.wasm` 使用 `application/wasm`。确认 `/miaview/sdk/index.mjs`、`/miaview/renderer/index.html` 和 `/miaview/renderer/build-identity.json` 可访问。支持 HTTP、HTTPS、localhost 和局域网地址；示例使用 `diagnostics: false`，这组配置只需静态文件。

- **预压缩与 GitHub Pages 说明**：静态包提供 `.wasm.br`/`.wasm.gz` 与 `miacode-skins.rcc.br`；托管在 GitHub Pages 等不支持自定义 `.br` 响应头的平台时，平台仅会按浏览器协商动态返回 gzip 或原始文件（WebKit 常见接收 gzip），不影响功能但冷加载字节高于 Brotli 直出。
- **跨域嵌入与 CORS 要求**：跨源加载时，托管 `sdk/*.mjs` 与相关模块的服务器须返回 `Access-Control-Allow-Origin`；宿主或渲染器通过 `fetch()` 探针/下载外部 `maidata`、`audio`、`cover`、`video` 时，资源服务器同样须允许对应来源读取并按需处理预检请求；混合内容与媒体编码能力遵循浏览器策略。

## 替换现有播放器

把详情页原播放器 iframe 换为一个容器。用下方模块替换旧 iframe 的加载与消息监听，原页面继续持有难度列表和业务状态。SDK 会创建 iframe，并在其中显示预览、播放控制和设置面板。

```html
<div style="container-type: inline-size">
  <div id="chart-preview" style="height: min(72dvh, 100cqw * 865 / 741)"></div>
</div>
```

`layout: "fit"` 让 iframe 填满宿主容器。完整面板默认按 `741∶865` 布局，上面的容器高度上限让面板适合窄卡片。宿主也可以分别指定容器的宽和高，并在创建选项中加入 `panelLayout: "fill"`，使面板填满容器。画布分辨率通过 `resolution` 或 `setCanvasSize()` 设置。

将以下模块保存为网站自己的 `chart-player.mjs`。入口采用浏览器 ES module，可与现有 React 或 Next.js 页面配合使用。

```js
import { createPreview } from "/miaview/sdk/index.mjs";

export function mountChartPlayer(container, chart, handlers = {}) {
  const abort = new AbortController();
  const { signal } = abort;
  const preview = createPreview(container, {
    rendererUrl: "/miaview/renderer/index.html",
    layout: "fit",
    diagnostics: false,
    resolution: { width: 1080, height: 1080 },
  });

  const fileBlob = async url => {
    if (!url) return undefined;
    const response = await fetch(url, { signal });
    if (!response.ok) throw new Error(`预览资源加载失败（HTTP ${response.status}）`);
    return response.blob();
  };

  let firstPlay = true;
  const unsubscribe = [
    preview.on("progress", event => handlers.onProgress?.(event)),
    preview.on("playing", event => {
      handlers.onPlaying?.(event);
      if (firstPlay) {
        firstPlay = false;
        void Promise.resolve()
          .then(() => handlers.onFirstPlay?.(chart.id))
          .catch(error => handlers.onError?.(error));
      }
    }),
  ];

  const ready = (async () => {
    const [, maidata, audio, cover] = await Promise.all([
      preview.ready,
      fileBlob(chart.maidataUrl),
      fileBlob(chart.audioUrl),
      fileBlob(chart.coverUrl),
    ]);
    signal.throwIfAborted();
    return preview.load({
      maidata,
      audio,
      cover,
      video: chart.videoUrl ? new URL(chart.videoUrl, location.href).href : undefined,
      difficulty: chart.difficulty,
    });
  })();

  return {
    ready,
    async selectDifficulty(id) {
      await ready;
      await preview.selectDifficulty(Number(id));
      return (await preview.getState()).difficultyId;
    },
    destroy() {
      abort.abort();
      for (const stop of unsubscribe) stop();
      preview.destroy();
    },
  };
}
```

将模块放在网站的 `public/chart-player.mjs`。以下代码可在详情页浏览器模块中调用。将 `#chart-difficulty` 和 `#chart-preview-status` 对应到网站现有的难度列表和状态区。

```js
import { mountChartPlayer } from "/chart-player.mjs";

export function attachChart(chart, { onFirstPlay } = {}) {
  const difficulty = document.querySelector("#chart-difficulty");
  const status = document.querySelector("#chart-preview-status");
  const report = error => { status.textContent = error.message; };
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const player = mountChartPlayer(document.querySelector("#chart-preview"), chart, {
    onProgress: ({ stage }) => { status.textContent = stage; },
    onFirstPlay,
    onError: report,
  });

  let selected;
  difficulty.disabled = true;
  void player.ready.then(info => {
    if (signal.aborted) return;
    difficulty.replaceChildren(...info.charts.map(item => new Option(item.label, item.id)));
    difficulty.value = selected = String(info.difficultyId);
    difficulty.disabled = false;
    status.textContent = info.title;
  }).catch(error => { if (!signal.aborted) report(error); });

  difficulty.addEventListener("change", async () => {
    difficulty.disabled = true;
    try {
      selected = String(await player.selectDifficulty(difficulty.value));
    } catch (error) {
      if (!signal.aborted) report(error);
    } finally {
      if (!signal.aborted) {
        difficulty.value = selected;
        difficulty.disabled = false;
      }
    }
  }, { signal });

  return () => {
    lifetime.abort();
    player.destroy();
  };
}

const detach = attachChart({
  id: "demo",
  maidataUrl: "/charts/demo/maidata.txt",
  audioUrl: "/charts/demo/track.mp3",
  coverUrl: "/charts/demo/bg.jpg",
  videoUrl: "/charts/demo/bg.mp4",
  difficulty: 5,
});
```

切换作品或卸载组件时调用返回的 `detach()`。React 页面可在客户端 effect 中创建播放器，并把 `detach` 作为清理函数。难度列表由 React 管理时，用 `info.charts` 和 `info.difficultyId` 更新组件状态。网站已有浏览量处理函数时，可将其传给 `onFirstPlay`，沿用网站的计数和显示逻辑。

## 对接字段和事件

| 项目 | 接法 |
| --- | --- |
| 谱面 | `maidata.txt` 读取成 Blob 后传入 `maidata`。也可传谱面正文或 `{ url: "…" }` |
| 音乐 | `track.mp3` 对应 `audio`。可传 Blob 或 URL |
| 封面 | 将宿主提供的封面 URL 或 Blob 传入 `cover`。缺省时省略 |
| 视频 | 将宿主提供的视频 URL 或 Blob 传入 `video`。缺省时省略 |
| 初始难度 | 将谱面已有的难度编号传入 `load()` 的 `difficulty` |
| 切换难度 | 侧栏调用 `player.selectDifficulty(id)`，等待成功后按返回的实际编号更新选中项 |
| 加载状态 | `onProgress({ stage, progress })` 提供阶段和 0 到 1 的进度，`player.ready` 返回谱面加载结果 |
| 播放事件 | `onPlaying({ elapsedMs })` 在实际开始或恢复播放时触发，单位为毫秒。首次播放用 `onFirstPlay(chartId)` 接到网站原有的浏览量处理函数 |

网站按作品保留现有的浏览量去重策略。示例对单次播放器挂载去重，跨组件重挂的去重由网站负责。谱面、音乐和封面的请求沿用网站登录态。需要鉴权的视频由宿主获取 Blob 或签发播放器可读取的 URL。媒体跨域部署时，由资源服务器允许播放器来源读取相应资源。

## 产物与示例

当前仓库直接维护工作台、轻量独立播放器与两套 SDK 的共享源码。Pages 输出的 `feature/editor/`、`feature/preview/` 和 `feature/examples/sdk-preview/` 分别提供完整编辑器、独立播放器与播放器 SDK 接入站。部署完整编辑器选择 `miaview-editor`，网站详情页接入播放器选择 `miaview-preview-static` 的 `sdk/`、`renderer/`、`ui/` 和 `services/` 目录（生成的 Qt JS/WASM 随构建产物提供）。

仓库提供 [HTML 接入站示例](../examples/sdk-preview/index.html)、[React 示例](../examples/react-preview.jsx)与[网站资源适配器](../examples/chart-website-adapter.mjs)。
