# 播放器 SDK 接入网站

本页随纯播放器 SDK demo 打包。左侧可载入内置示例谱面、打开本地谱面或文件夹、切换难度与画幅并替换媒体，右侧由 `createPreview()` 挂载播放器。页面下方列出完整属性名称与作用表，包括 `createPreview()` 初始化选项、`load()` 谱面与 `UrlResource` 远程资源输入、`setResources()` / `setPlayback()` / `setMediaSettings()` / `setPerformance()` 控制属性，以及可折叠展开的 `setSettings()` 显示与渲染属性、常用方法事件和可复制的最小接入示例。

## 在线使用

- 播放器 SDK 接入站：[https://team-miacode.github.io/MiaView_Web/standalone-preview/examples/sdk-preview/index.html](https://team-miacode.github.io/MiaView_Web/standalone-preview/examples/sdk-preview/index.html)
- 独立播放器：[https://team-miacode.github.io/MiaView_Web/feature/preview/](https://team-miacode.github.io/MiaView_Web/feature/preview/)
- 完整版编辑器：[https://team-miacode.github.io/MiaView_Web/feature/editor/](https://team-miacode.github.io/MiaView_Web/feature/editor/)
- 线上部署记录：[https://team-miacode.github.io/MiaView_Web/deployment.json](https://team-miacode.github.io/MiaView_Web/deployment.json)

## 本地运行与静态部署

构建后以 HTTP 托管整个输出目录，访问站点根路径即可。输出目录内可运行 `python examples/sdk-preview/serve.py`，本地入口为 `http://127.0.0.1:3031/`（同时兼容 `http://127.0.0.1:3031/examples/sdk-preview/index.html`）。
