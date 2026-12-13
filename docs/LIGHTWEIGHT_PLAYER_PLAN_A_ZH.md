# 轻量独立播放器改造计划（方案 A：保留 Qt/WASM 内核与纯播放器裁剪）

日期：2026-12-04。状态：阶段一实施，阶段二待实测评估。

基线与分支现状：
- 当前工作区检出为 `standalone-preview` 的 `8e6b0d7`，远端 `origin/standalone-preview` 已领先 4 个提交至 `02e45c1`（其中 `sdk-source.json` 固定 `2080d91`，该源码已包含 `.rcc` 拆分与 `sync:products`）。
- 本地 `renderer/` 已存在 `.rcc` 外置拆分产物，但当前工作区源码与 `origin/feature/web-editor-migration`（最新完整编辑器分支）及 `02e45c1` 存在版本差；方案 B 已弃用。

交付目标：保留 Qt6 Quick/WASM 渲染内核与上游渲染管线，通过明确发布基线与三层产物契约、重构播放器依赖边界、剥离编辑器字体/大图与非预览产物、压缩大体积音效，将独立播放器 `miaview-preview` 裁剪为轻量纯静态部署包，并将阶段二延后至阶段一实测后再决定。

## 背景与现状分析

当前 `miaview-preview` 与 `miaview-editor` 的运行期体积几乎一致（最新 `.rcc` 拆包版运行目录为 `73.70 MiB`，含 `.br` 与 `.gz` 预压缩副本为 `95.35 MiB`；未拆包旧版为 `186.21 MiB`）。造成播放器臃肿的原因并非播放界面代码本身，而是打包与静态导入耦合：

1. **底座与自有业务体积分布**：实测 `miacode-preview.wasm`（`21.87 MiB` / Brotli `6.63 MiB`）中，自有业务静态库合计不足 `5 MiB`（`libmiaview_editor.a` `0.08 MiB`、`libmiaview_timeline.a` `0.54 MiB`、以及 `miacode_*` 核心库），其余约 `16–17 MiB` 为 Qt6 Quick/Gui/Qml 运行时底座。不更换 Qt 底座无法大幅压低主 WASM 自身体积。
2. **外围非播放器资产冗余**：当前 `miaview-preview` 仅在入口处剔除了 `sdk/editor.*` 与 `renderer/editor.*`，仍完整携带并静态牵连约 `33+ MiB` 仅编辑器/分析/导出所需的资产，包括 `miacode-analysis.wasm`/`.js`、`miacode-export.rcc`、`vendor/mediabunny`、`ui/components/fonts/`、`ui/components/icons/app.png`、`sfx/track_start.wav` 以及完整 `ui/workbench/` 与 `services/`。
3. **预压缩副本账目**：`native/artifacts.mjs` 默认同时生成 `.br`（`6.63 MiB`）与 `.gz`（`8.04 MiB`）两份主 WASM 预压缩副本（仅这两份副本就占 `14.68 MiB`）。计入主 WASM 原件（`21.87 MiB`）以及必须保留的 `miacode-slides.rcc`（`4.87 MiB`）、`miacode-skins.rcc`（`3.67 MiB`）、`miacode-hud.rcc`（`3.49 MiB`）后，已达 `48.57 MiB`（尚未含 JS、CSS、图标与音效）。因此，验收体积红线必须按“是否保留双预压缩副本”分档设定。
4. **未压缩 WAV 音效占用高**：剩余 13 个播放音效 WAV 合计 `5.75 MiB`（其中 `touch_Hold_riser.wav` 占 `2.32 MiB`），且 Brotli/Gzip 对 PCM WAV 几乎无压缩效果。

## 量化目标与体积红线（阶段一）

| 评估维度 | 现状（拆包版同包） | 阶段一目标与验收红线 | 说明 |
| --- | --- | --- | --- |
| 纯静态部署目录（无 `.br`/`.gz`，由 CDN 动态压缩） | `73.70 MiB` | 预期 `35.6–36.5 MiB`，红线 **`≤ 38 MiB`** | 最大单文件 `miacode-preview.wasm` **`≤ 22 MiB`** |
| 纯静态部署目录（仅保留 `.br` 预压缩副本） | — | 预期 `44.5–45.6 MiB`，红线 **`≤ 46 MiB`** | 含 `miacode-skins.rcc.br`，适用于仅分发 Brotli 的静态托管渠道 |
| 纯静态部署目录（保留 `.br` + `.gz` 双预压缩副本） | `95.35 MiB` | 预期 `50.5–52.0 MiB`，红线 **`≤ 54 MiB`** | 适配当前 `native/artifacts.mjs` 默认双压缩输出 |
| 单用户首次冷加载流量（Brotli） | `30–46 MiB` | 预期 `14–18 MiB`（默认关 HUD 约 `14–15 MiB`；开 HUD 约 `18 MiB`） | 固定谱面、空缓存、目标静态服务实测传输字节与 `Content-Encoding` |
| 与对照基准一致性 | — | 逻辑统计与画布尺寸精确相等；画面与音效满足可判定容差 | 见下文“验收口径”章节 |
| 对完整网页编辑器的影响 | — | 零功能/样式回归 | 共用主源码，按三层产物契约输出 |

## 发布基线与三层产物契约

实施前必须先统一源码基线，并将“构建校验用 SDK 产品包”“demo 包”与“最终纯静态部署目录”明确拆分为三层产物，解决 `build-sdk-preview-demo.mjs`（要求输入包携带 `scripts/verify.mjs`）、`tests/product-closure.mjs`（依赖 `scripts/` 与 `native/`）与纯静态部署目录之间的契约冲突：

1. **源码基线统一（开工前置）**：
   - 将源码基线同步至已包含 `.rcc` 拆分与 `sync:products` 的统一发布基线（对齐 `origin/standalone-preview` `02e45c1` 固定的 `2080d91` 与 `origin/feature/web-editor-migration` 相关 `.rcc` 外置能力），确保 `sdk-source.json`、工作流及原生指纹来源一致。
   - 阶段一 feature 分支从完整编辑器 `67cb1cc` 建立，位于独立工作树。静态主交付选择 `.br + .gz`，另两档生成并独立验证。
   - **裁剪前校验**：先在未裁剪源码树上完成 `npm run check:source` 与原生指纹校验，再执行产物拆分与裁剪打包。
2. **三层产物职责与生成入口**：
   - **第一层：可校验 SDK 产品包（`build-devtools/products/preview`）**
     - 生成入口：`scripts/sync-products.mjs --runtime`。
     - 内容：仅保留纯播放器所需的运行时资产与代码，同时保留 `scripts/`、`native/`、`tests/tsconfig.json`、`source-config.json`，供 `scripts/verify.mjs`、`tests/product-closure.mjs` 与 demo 打包脚本校验。
   - **第二层：SDK 接入测试站 demo（`build-devtools/sdk-preview-demo`）**
     - 生成入口：`scripts/build-sdk-preview-demo.mjs`（消费第一层可校验 SDK 产品包，先运行其内置 `scripts/verify.mjs`，再组装 `examples/sdk-preview/` 与运行目录）。
   - **第三层：纯静态部署目录（`build-devtools/preview-static`）**
     - 生成入口：在第一层产品包通过源码指纹与闭包校验后，由专用静态导出步骤（或 `scripts/sync-products.mjs` 的 `--static` 输出模式）产出。
     - 内容：仅包含运行所需文件（`index.html`、`app.mjs`、`page.css`、`sdk/`、`renderer/`、`ui/`、`services/`），剔除 `scripts/`、`native/`、`.assets/`、`tests/`、`docs/`、`dev/`、`backend/`。按发布渠道配置选择“无预压缩 / 仅 `.br` / 保留 `.br+.gz`”。
     - 文件复制与档位过滤完成后重建运行时清单，对最终目录独立核验文件哈希、必需资源、预压缩内容、路径闭包及体积。
   - 完整编辑器分支的构建工作流归档第三层为 `miaview-preview-static`。现有在线 SDK demo 使用完整运行时，体积与传输指标以静态产物为准。

## 阶段一具体改造清单

### 1. 重构播放器依赖边界与非预览 API 契约（必须先于删除文件）

- **现状缺陷**：
  - `renderer/player-engine.mjs` 第 79 行在引擎初始化阶段直接执行 `new CoverPvFrames(...)`；
  - `renderer/player-engine.mjs` 第 472–473 行的普通 PV `play()` 路径直接调用来自 `renderer/video-export.mjs` 的 `seekVideo()`；
  - `sdk/index.mjs` 第 361–399 行在 `createPreview()` 上暴露了导出、片头试听、封面及分析方法（如 `getExportCapabilities`、`setIntroAudition`、`setExportPreview`、`startExport`、`cancelExport`、`getExportStatus`、`getAnalysis`、`editorCommand` 等）。
  - 若仅将 5 个模块改为动态 `import()` 再从包中删除，会导致普通 PV 播放失败或在调用非预览 API 时发起 404 请求。
- **改造内容**：
  1. **抽离共用视频定位函数**：将 `seekVideo()` 从 `renderer/video-export.mjs` 移至播放器与编辑器共用的视频模块（如 `renderer/video-presentation.mjs` 或独立的 `renderer/video-seek.mjs`），彻底切断普通 PV 播放对 `video-export.mjs` 的依赖。
  2. **按产品隔离并懒加载非预览模块**：移除 `renderer/player-engine.mjs` 顶部对 `video-export.mjs`、`cover-pv.mjs`、`intro-audition.mjs`、`export-preview.mjs`、`analysis-client.mjs` 的静态导入；将 `CoverPvFrames` 改为仅在调用封面相关指令时懒构造与动态加载（不在 `createPlayerEngine` 启动路径构造）。裁剪时使用纯播放器功能入口替换编辑器加载入口，使静态依赖自然闭合。
  3. **明确纯播放器非预览接口契约**：
     - 根据 `identity.product === "preview"`（或等价能力标识）在 `renderer/player-controller.mjs` / `sdk/index.mjs` 入口显式拦截纯播放器不支持的导出、片头、封面、谱面分析与纯编辑指令。
     - 调用上述方法时**直接拒绝并返回明确错误**（例如“当前独立播放器包不支持视频导出/谱面分析功能”），**严禁发起动态 `import()` 或请求任何已剔除文件**。
     - 编写专项验证用例：在纯播放器静态目录中依次调用被禁用的导出/分析/封面接口，断言返回预期错误且网络层 0 次 404 请求。
  4. **纯预览包剔除的引擎与导出文件**：
     - `renderer/miacode-analysis.js`、`renderer/miacode-analysis.wasm` 及其 `.br`/`.gz`
     - `renderer/miacode-export.rcc`
     - `renderer/vendor/mediabunny/` 完整分发目录。纯预览保留由现有库按选定导出打包的 PV 解码模块及许可证，继续支持软件解码。
     - `renderer/video-export.mjs`、`renderer/export-audio.mjs`、`renderer/export-preview.mjs`、`renderer/export-wav.mjs`、`renderer/cover-pv.mjs`、`renderer/intro-audition.mjs`、`renderer/analysis-client.mjs`、`renderer/analysis-worker.mjs`
     - `renderer/sfx/track_start.wav`

### 2. 剥离编辑器字体与大图（同步修改生成器）

- **现状问题**：`ui/components/theme.css` 第 1 行 `@import url("./fonts.css");` 由 `scripts/sync-ui.mjs` 第 43 行生成写入，静态引入了 `9.20 MiB` 编辑器专用 WOFF2 字体；`ui/components/icons/app.png`（`1.93 MiB`）仅用于编辑器欢迎/关于界面。
- **改造内容**：
  - 修改 `scripts/sync-ui.mjs` 第 43 行及 `ui/components/theme.css`，移除 `@import url("./fonts.css");`。
  - 在完整编辑器顶层入口（`index.html` / `page.css`）与 SDK 编辑器 iframe 入口（`renderer/editor.html`，供 `sdk/editor.mjs` 使用）显式引入 `ui/components/fonts.css`，避免同步 UI 时覆写丢失。
  - 纯预览包保留 `renderer/player.css` 既有的系统字体栈，并剔除 `ui/components/fonts/`、`ui/components/fonts.css` 与 `ui/components/icons/app.png`。
  - 验证要求：必须同时在完整编辑器页面和 SDK 编辑器 iframe 中核验自定义编程字体（Maple Mono / Resource Han Rounded）正常加载生效。

### 3. 按依赖闭包裁剪 `ui/` 与 `services/`

根据预览入口（`sdk/index.mjs`、`renderer/player.mjs`、`renderer/player-controls.mjs`、`products/preview/app.mjs`）闭包结果，纯预览包仅保留以下模块，剔除其余编辑/工程管理/快捷键文件：

- **`ui/workbench/`（保留 5 个）**：`audio-settings.mjs`、`note-statistics.mjs`、`preview-panel.mjs`、`preview-settings.mjs`、`preview-transport.mjs`。
- **`services/`（保留 9 个）**：`appearance-assets.mjs`、`chart-folder.mjs`、`chart-resources.mjs`、`database.mjs`、`demo-chart.mjs`、`preference-assets.mjs`、`preview-appearance.mjs`、`user-appearance.mjs`、`user-fonts.mjs`。
- **`ui/components/`**：保留基础组件脚本、主题样式、`ui/components/notes/`（约 `0.12 MiB`）与 `ui/components/icons/*.svg`（约 `0.07 MiB`），剔除 `app.png` 与无用编辑图标。

### 4. 压缩大体积播放音效并统一加载入口

- **现状问题**：`renderer/player-engine.mjs` 在谱面首载（约第 740–755 行）与切换难度补载（约第 803–810 行）两处分别硬编码拼接 `./sfx/${file}` 拉取 WAV。
- **改造内容**：
  1. **收口统一音效解析**：将首载与切换难度补载收口到同一套基于 `artifact-manifest.json` 解析的音效加载函数，不改动上游 `vendor/MiaCode` 返回的逻辑文件名（如 `answer.wav`、`touch_Hold_riser.wav`）。
  2. **保守压缩策略（默认）**：保留短触发音（如 `answer.wav` `0.06 MiB`、`clock.wav` `0.03 MiB`、`touch.wav` `0.05 MiB` 等极短脉冲判定音）为原 WAV 以规避编码器前置填充延迟风险；仅对大体积音效（首要为 `touch_Hold_riser.wav` `2.32 MiB`，及 `touch_hanabi.wav` `0.71 MiB`、`slide_break_start.wav` `0.58 MiB`、`slide.wav` `0.47 MiB`、`break_slide.wav` `0.39 MiB`、`break.wav` `0.37 MiB`、`slide_break_slide.wav` `0.28 MiB` 等）转码为跨三端原生支持格式（M4A/AAC 或 MP3），预期将 13 个音效总计从 `5.75 MiB` 压降至约 `0.8–1.2 MiB`。
  3. **三端解码实测**：在 Chromium、Firefox、WebKit 上对照原 WAV 实测转码后 `AudioContext.decodeAudioData()` 的起音偏移（onset offset）与持续段时长，确认节拍与衔接无明显偏差。

### 5. 打包脚本、哈希与校验脚本适配

- **`scripts/build-identity.mjs`**：
  - `rendererVersion()` 不再无条件读取 `renderer/vendor/mediabunny/index.mjs`，改为仅当该文件存在（或产品包含导出能力）时参与哈希计算。
  - 在 `build-identity.json` 写入 `product: "editor" | "preview"` 标识。
- **`scripts/update-artifacts.mjs`**：改为按目标 `renderer/` 实际存在的文件生成 `artifact-manifest.json`，移除对 `vendor/mediabunny/*` 的无条件写入。
- **`scripts/verify.mjs`**：根据 `identity.product` 区分必检清单，`preview` 模式下跳过对 `miacode-analysis.*`、`miacode-export.rcc` 与 `vendor/mediabunny` 的强存在检查。
- **`scripts/sync-products.mjs` 与 `scripts/build-sdk-preview-demo.mjs`**：
  - 确保可校验产品包（`products/preview`）与 demo 打包链路兼容上述裁剪清单。
  - 增加纯静态部署目录导出与独立静态目录校验入口（校验清单哈希、必需文件、无非预览残余及零未解析引用）。
- **`tests/product-closure.mjs`**：适配裁剪后的 `preview` 产品路径闭包与共享边界校验。

## 阶段二（延后决策）：纯预览原生 CMake 目标

**执行前提**：阶段二暂不启动，需待阶段一落地并完成实测体积与冷加载验收后，再评估是否值得投入原生构建维护成本。

若后续决定启动阶段二，开工前必须单独核对以下原生依赖边界，**不得按旧清单盲删**：

1. **`document-bridge` 为播放器核心依赖，不可直接删除**：
   - `renderer/player-controller.mjs` 第 139–145 行的 `selectDifficulty` 依赖 `engine.getDocument()` 与 `document.selectDifficulty`。
   - `native/browser-host.cpp` 第 675–705 行的 `miacode_load`、`miacode_document`、`miacode_document_command` 均依赖 `editorDocument.workspace`（`ChartWorkspace` / `document-bridge`）。
2. **必须先列出完整导出符号与资源清单**：
   - 在改动 `native/CMakeLists.txt` 前，先盘清纯预览路径实际调用的所有 `miacode_*` C 导出函数、关联 C++ 单元与 Qt 资源，再明确可删除的纯编辑/封面/导出/时间轴目标（如 `cover-scene`、`editor-bridge`、`export-bridge`、`miaview_editor`、`miaview_timeline`、`miacode-analysis`、`miacode-export.rcc` 等）。
3. **独立原生验收**：
   - 若实施阶段二，必须在编译出的纯预览 WASM 上单独验收谱面加载、切换难度、设置更新与静态资源注册路径。

## 验收口径（可判定指标）

阶段一完成后按以下可判定标准逐项验收：

1. **产物清单与体积红线**：
   - 裁剪前在完整源码上通过 `npm run check:source` 与源码指纹校验。
   - 分别校验第一层 `products/preview`（`npm run check:products`、`npm run check`）、第二层 `sdk-preview-demo`（`npm run build:sdk-preview-demo`）与第三层纯静态部署目录 `preview-static`（独立静态清单校验）。
   - 纯静态部署目录总大小符合对应预压缩档位红线（无预压缩 `≤ 38 MiB`；仅 `.br` `≤ 45 MiB`；`.br+.gz` `≤ 54 MiB`），且 `miacode-preview.wasm ≤ 22 MiB`。
2. **冷加载真实流量实测**：
   - 启动目标静态服务（启用 Brotli/Gzip），在**空缓存**条件下加载固定标准测试谱面，分别实测并记录以下两种场景的实际网络传输字节总数与响应头 `Content-Encoding`：
     - 场景 1：产品默认设置，记录默认 HUD 行为；
     - 场景 2：播放前显式关闭全部 HUD；
     - 场景 3：显式开启计时、谱面信息及统计 HUD。每组测到首次播放位置超过 0.3 秒，启用 HUD 时同时等待 HUD 资源传输完成。
3. **逻辑统计、画面与音效可判定一致性**：
   - **统计与画布尺寸**：同一谱面、皮肤（DX/SD）、HUD 开关、分辨率与时间点下，`noteCount`、六项 `statistics` 与画布 `[width, height]` 与基准精确相等（扩充利用 `tests/preview-parity-smoke.mjs` 检查项）。
   - **画面差异容差**：纯静态包与未裁剪 Web 播放器同参数同帧截图对比，平均 RGBA 通道差须小于 1.5。以未裁剪 Web 版作为桌面对照基准，静态包与桌面的平均差不得高于基准差加 1.5。
   - **音效时间容差**：针对转码音效，在 Chromium、Firefox、WebKit 三端对照原 WAV 实测解码后起音偏移与持续段长度，起音以 1 ms RMS 首次达到各自峰值的 5% 判定，起音绝对偏差须小于 5 ms，解码总时长绝对偏差须小于 10 ms。
4. **最终静态目录三端浏览器与接口回归**：
   - 在 Chromium、Firefox、WebKit 下直接托管**最终裁剪后的静态部署目录**运行验收：
     - 独立预览页与 SDK 嵌入（`controls: true` 与 `controls: false` 两种模式）全流程可用，无任何 404 请求与未捕获控制台错误；
     - 覆盖谱面/音乐/封面/PV 正常播放（验证 `seekVideo` 抽离生效）、切换难度、预览设置与音频设置覆盖层、皮肤与 HUD 挂载；
     - 在纯播放器中显式调用已禁用的导出、封面合成与分析接口，验证返回明确错误且网络层无 404 请求。
5. **完整编辑器不回归**：
   - 运行 `npm test`、`npm run check:types` 及编辑器相关验收，重点核验完整编辑器顶层页面（`index.html`）与 SDK 编辑器 iframe（`sdk/editor.mjs` -> `renderer/editor.html`）均能正常加载 `ui/components/fonts/` 字体，且分析、封面、视频导出功能正常。
