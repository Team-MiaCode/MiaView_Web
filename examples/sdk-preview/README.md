# 播放器 SDK 接入网站

本页随纯播放器 SDK demo 打包，业务代码仅通过公开入口 `sdk/index.mjs`（`createPreview()`）接入播放器，不依赖 `services/*`、`ui/*` 或 `renderer/*` 内部模块。左侧内置静态 HTTP 示例资源（`demo/maidata.txt`、`demo/track.mp3`、`demo/cover.png`），支持一键载入示例谱面、通过远程 URL 表单载入自定义远程谱面与媒体地址、打开本地谱面或文件夹，并切换难度与画幅、替换媒体。右侧由 `createPreview()` 挂载播放器，页面下方列出完整属性名称与作用表（含 `createPreview()` 初始化选项、`load()` 与 `UrlResource` 远程资源输入、`setResources()` / `setPlayback()` / `setMediaSettings()` / `setPerformance()`、可折叠的 `setSettings()` 显示与渲染属性、常用方法事件及可复制的最小接入示例）。

## 在线使用

- 播放器 SDK 接入站：[https://team-miacode.github.io/MiaView_Web/examples/sdk-preview/index.html](https://team-miacode.github.io/MiaView_Web/examples/sdk-preview/index.html)
- 独立播放器：[https://team-miacode.github.io/MiaView_Web/preview/](https://team-miacode.github.io/MiaView_Web/preview/)
- 完整版编辑器：[https://team-miacode.github.io/MiaView_Web/](https://team-miacode.github.io/MiaView_Web/)
- 线上部署记录：[https://team-miacode.github.io/MiaView_Web/deployment.json](https://team-miacode.github.io/MiaView_Web/deployment.json)

## 内置示例资源

`examples/sdk-preview/demo/` 下随站点发布以下静态 HTTP 资源，默认由 `app.mjs` 基于 `import.meta.url` 解析并通过 `preview.load()` 以远程 URL 形式载入：

- `demo/maidata.txt`：内置示例谱面（120 BPM，含可切换的 Lv.12 / Lv.13 双难度）。
- `demo/track.mp3`：配套 12 秒 120 BPM 轻量测试音频。
- `demo/cover.png`：配套 512×512 几何风格封面图。

## 本地运行与静态部署

构建后以 HTTP 托管整个输出目录，访问站点根路径即可。输出目录内可运行 `python examples/sdk-preview/serve.py`，本地入口为 `http://127.0.0.1:3031/`（同时兼容 `http://127.0.0.1:3031/examples/sdk-preview/index.html`）。
