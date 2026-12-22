# 轻量播放器阶段一交接记录

## 基线和交付

- 分支 `codex/feature/lightweight-player-phase-one` 以完整编辑器 `67cb1cc` 为起点。SDK 发布分支 `02e45c1` 固定源码 `2080d91`，后者是 `67cb1cc` 的祖先。两条源码均锁定 MiaCode `dbfb93b1`。原工作区 `8e6b0d7` 及本地子模块、计划文档和资源变动保留。
- 复用原生指纹相同的 Release WASM。缓存清单和当前签出的 HTML 字节数存在差异，重新生成清单后，裁剪前的 `check:source` 通过。阶段一的 `check:source` 也通过。
- 主交付保留 Brotli 与 Gzip 预压缩副本。构建工作流归档静态包和 SDK demo，新增面向 Ubuntu 上 Chromium、Firefox、WebKit 的独立验收。在本地使用 SDK 发布分支同一套 demo 源码，保留选谱、难度、画幅和媒体替换。现有在线测试页继续走原 Pages 部署入口。
- SDK 保留 `createPreview`、`ready`、`load`、`getDocument`、`setResources`、`selectDifficulty`、播放队列、画布与设置、事件与销毁。纯播放器在命令边界拒绝编辑、分析、封面合成及导出功能。预览包中将现有 Mediabunny 解码能力打包成单独模块并附许可证。
- 七个大音效转为 MP3，另外六个保留 WAV。十三个音效合计 1,019,176 字节，约 0.97 MiB。首载与难度切换共用按清单校验的解码入口。

## 本地产物

| 产物 | 字节 | MiB |
| --- | ---: | ---: |
| `build-devtools/products/preview` | 65,685,575 | 62.64 |
| `build-devtools/sdk-preview-demo` | 56,171,565 | 53.57 |
| `build-devtools/preview-static-none` | 38,170,716 | 36.40 |
| `build-devtools/preview-static-br` | 47,671,065 | 45.46 |
| `build-devtools/preview-static` | 56,163,994 | 53.56 |

主 WASM 为 22,928,835 字节（21.87 MiB），并已纳入 `miacode-skins.rcc.br`（2,490,425 字节，Brotli q9）。三档均通过清单哈希、必需文件、资源闭包、解压与体积校验（上限分别 38 / 46 / 54 MiB）。SDK 和静态目录在主工作流程中独立校验，demo 通过浏览器加载验证。

## 冷加载和音效

每组启动新的浏览器上下文，打开同一个内存谱面及媒体资源，轮询实测播放推进超过 0.3 秒且暂停后保留进度。有 HUD 的用例同时等待 HUD 资源响应完成。下表为启用 `miacode-skins.rcc.br` 收口后的 `PerformanceResourceTiming.transferSize`，完整编码正文口径见每端 JSON。两端各场景采用 `Content-Encoding: br` 的响应正文合计 9,499,864 字节（主 WASM、JS 与 `miacode-skins.rcc`），其余网络资源无压缩编码（含 `miacode-slides.rcc` 与 `miacode-hud.rcc`）。

| 浏览器 | 产品默认 HUD | 显式关闭 HUD | 显式开启 HUD |
| --- | ---: | ---: | ---: |
| Chromium | 19,099,595 B (18.21 MiB) | 15,410,005 B (14.70 MiB) | 19,068,001 B (18.18 MiB) |
| Firefox | 19,121,744 B (18.24 MiB) | 15,432,154 B (14.72 MiB) | 19,090,150 B (18.21 MiB) |

两个浏览器默认都请求 HUD 资源。关闭与启用之间相差一个 3.49 MiB 的 HUD RCC。收口后默认和开启 HUD 均约 18.2 MiB、显式关闭约 14.7 MiB。Chromium 与 Firefox 在七个 MP3 上的最大起音绝对偏差均为 1 ms，解码总时长差均为 0 ms。

## 回归与剩余验收

- Chromium、Firefox 通过真实静态目录的独立页、SDK demo、两种 `controls` 模式、外部媒体、本地和软件 PV 解码、难度切换、设置面板、自定义皮肤、禁用命令拒绝与销毁测试。实测无资产 404 或未捕获浏览器错误。
- Windows Playwright WebKit 可以初始化独立页和 Qt 画布，宿主环境的 `AudioContext`、`OfflineAudioContext` 均为 `undefined`，因而谱面播放和转码音效无法测量。Ubuntu 的三端 CI 用例已写入工作流，尚无运行记录。
- Chromium 的源目录与裁剪静态包在 DX、SD 方形画面开启和关闭 HUD 的四个测试帧上，平均 RGBA 通道差均为 0。裁剪包与桌面参考的平均通道差约为 0.027 至 0.417，与完整 Web 的桌面对照差相同。音符数、六项统计以及画布尺寸均一致。
- 单元测试 141 项、类型检查、分析 Worker、封面谱面帧、导出预览、实际视频导出与取消、完整编辑器和 SDK iframe 的字体测试、播放器生命周期、跨域 SDK、产品回归、项目 Pages 构建和浏览器回归均通过。

- Chrome 的严格 PV 合成同步测试在 0.25 倍速的阈值为 16.67 ms。本次独立复跑为 63.33 ms，指向未改动的 67cb1cc 基线时为 36.67 ms。两次都超过阈值，普通 PV 播放和软件解码用例通过。

## 复现

在本 feature 工作树中安装锁定依赖，先生成或获取匹配原生指纹的运行时，再执行以下命令：

```sh
npm ci
npm run check:source
npm run sync:products -- --runtime
npm run check:products
npm run build:preview-static
npm run build:preview-static -- build-devtools/products/preview build-devtools/preview-static-br br
npm run build:preview-static -- build-devtools/products/preview build-devtools/preview-static-none none
npm run build:sdk-preview-demo -- build-devtools/products/preview build-devtools/sdk-preview-demo .
```

以 HTTP 提供静态目录。SDK demo 的入口为 `examples/sdk-preview/index.html`。用 `MIACODE_BROWSER` 选择浏览器执行 `npm run test:preview-static`，报告位于 `build-devtools/preview-validation/`。使用 `MIAVIEW_STATIC_PARITY_ROOT=build-devtools/preview-static` 可将桌面对照测试同时指向真实静态目录。

阶段二建议暂缓。先在支持 WebAudio 的 WebKit 上补齐验收。冷加载的大额支出来自外置 RCC 和主 WASM，可先测量静态服务的 RCC 传输策略，再评估原生裁剪的实际收益。

## 后续交接计划

当前目标保持开启。WebKit 按用户决定暂缓，先完成可在现有环境执行的对照。交接时保留独立工作树和三个预压缩档位，所有新增实测记录放在 `build-devtools/preview-validation/`。当前分支的提交、推送和发布仍由用户决定。

| 顺序 | 接手动作 | 交付证据与判定 |
| --- | --- | --- |
| 1 | 从现有 feature 工作树继续。分别保留 `products/preview`、`sdk-preview-demo` 和 `preview-static`，使用自带 `.br` 与 `.gz` 的静态主交付作为后续浏览器测试输入。 | **已完成收口复核**：纳入 `miacode-skins.rcc.br` 后，`preview-static`（`56,163,994` B / `53.56 MiB`）、`preview-static-br`（`47,671,065` B / `45.46 MiB`）、`preview-static-none`（`38,170,716` B / `36.40 MiB`）三档全部通过（上限 54 / 46 / 38 MiB）；`npm run check:products` 通过（editor `335`、preview `154`）。`build-identity.json` 为 `miaview-web-2-9d1d815f7c40`（`product: "preview"`、`upstreamGitCommit: dbfb93b1b9819c96d2fc368df087d43a86ad31b4`、`nativeInputsFingerprint: ad0938fc294af6b32fda36f9f5d268c6859e46d1200248d29b632b452ab91d67`），`artifact-manifest.json` 共 `58` 项，主 WASM `22,928,835` B（SHA-256 `d1fe03ca1ad4a59167fd0a05309a349a777de802bc1bab2ebc2dc7099683869f`）。详见 `build-devtools/preview-validation/artifact-inventory.json`。 |
| 2 | 用同一台机器、浏览器版本、测试谱面和 `npm run test:pv-sync` 对照完整基线 `67cb1cc` 与当前 feature。在各自独立的浏览器上下文交替运行，各做三次，保留 0.25 倍速的逐帧结果。 | **已完成 3 轮全 8 倍速交替配对复测**（Chrome `158.0.8127.37`，平衡顺序 `baseline-r1 -> feature-r1 -> feature-r2 -> baseline-r2 -> baseline-r3 -> feature-r3`，双方共用同一 WASM SHA-256）。`0.25x` 与 `1.5x` 在基线和当前分支均呈同级偶发抖动，无稳定劣化，不改动生产代码；详见下文“全 8 倍速交替配对复测结果”及 `pv-sync-paired/all-rates-paired-summary.json`。 |
| 3 | 用户恢复 WebKit 验收后，在支持 WebAudio 的 Linux 或 macOS 环境用同一份静态包和 SDK demo 执行 `MIACODE_BROWSER=webkit npm run test:preview-static`。若获授权启用远端流程，可使用 `.github/workflows/web.yml` 中 `lightweight-preview-acceptance` 的 WebKit 矩阵。 | **已触发 CI Run `47264603632`**：`chromium`、`firefox` 矩阵通过，`webkit` 矩阵（Job `144815332642`）在步骤 11 失败；本地 Windows WebKit 26.5 仅完成 `/index.html` 与画布初始化（缺失 WebAudio）。详见文末“阶段一 CI 结果与阶段二开发验证记录”。 |
| 4 | 如需继续降低冷加载流量，在现有双预压缩主交付上比较静态服务的 RCC 响应压缩策略。固定谱面、浏览器、缓存状态和统计终点，分别测 HUD 默认、关闭和开启。 | **已完成对照并正式收口合入**：`native/artifacts.mjs` 为 `miacode-skins.rcc` 生成 Brotli q9 侧车 `miacode-skins.rcc.br`，`dev/server.mjs` 支持 `.rcc` Brotli 响应，已重新构建全部三层产物并通过双端 `test:preview-static` 验收（两浏览器三种场景稳定节省 `1,357,121` B / `1.294 MiB`）。 |

当前状态：阶段一已以提交 `aeb2314` 推送至 `origin/feature/lightweight-player-phase-one` 并完成 Run `47264603632`；阶段二（`MIAVIEW_PREVIEW_ONLY=ON`）已提交为 `5b1a95e`，经 `ef56959` 同步 `WebEditorDev`（`ad811b8`）并在 `b09d6d4` 接入 `.github/workflows/web.yml`。

### 全 8 倍速交替配对复测结果（顺序 2 续做）

使用同一版 Chrome（`158.0.8127.37`）按 `baseline-r1 -> feature-r1 -> feature-r2 -> baseline-r2 -> baseline-r3 -> feature-r3` 交替运行完整 8 个倍速（每倍速约 `216–218` 帧，验收阈值 `16.667 ms`），不因首个失败倍速中止。原始数据位于 `build-devtools/preview-validation/pv-sync-paired/all-rates-r{1..3}-{baseline,feature}.json`，汇总位于 `all-rates-paired-summary.json`。

| 倍速 | 基线超限帧数（3 轮） | 当前超限帧数（3 轮） | 基线中位数 P95 / 峰值 | 当前中位数 P95 / 峰值 |
| ---: | --- | --- | ---: | ---: |
| `0.25x` | `[11, 14, 0]` | `[0, 14, 0]` | `14.000 ms` / `44.667 ms` | `4.667 ms` / `14.000 ms` |
| `0.5x` | `[0, 0, 0]` | `[0, 0, 0]` | `12.667 ms` / `16.667 ms` | `10.000 ms` / `16.667 ms` |
| `0.75x` | `[0, 0, 0]` | `[0, 0, 0]` | `9.111 ms` / `11.333 ms` | `9.556 ms` / `11.333 ms` |
| `1.0x` | `[0, 0, 0]` | `[0, 2, 0]` | `4.667 ms` / `8.000 ms` | `8.000 ms` / `10.667 ms` |
| `1.25x` | `[0, 1, 0]` | `[4, 0, 0]` | `7.333 ms` / `11.333 ms` | `8.667 ms` / `12.667 ms` |
| `1.5x` | `[5, 3, 0]` | `[2, 1, 1]` | `10.000 ms` / `18.889 ms` | `10.000 ms` / `20.222 ms` |
| `1.75x` | `[1, 1, 1]` | `[2, 1, 2]` | `9.429 ms` / `19.905 ms` | `9.429 ms` / `19.524 ms` |
| `2.0x` | `[1, 0, 3]` | `[0, 2, 1]` | `9.000 ms` / `17.333 ms` | `9.667 ms` / `20.333 ms` |

- `1.5x` 逐帧位置分析：基线超限帧分布在稳态中后段（第 1 轮索引 `23/52/124/167/196`，第 2 轮索引 `34/148/196`，峰值 `21.111 ms`），当前分支同样分散在中后段或偶发单帧（`65/209`、`8`、`169`，峰值 `20.222 ms`），双方中位数 P95 同为 `10.000 ms`。
- `1.0x`（feature 第 2 轮索引 `0–1`）与 `1.25x`（基线第 2 轮索引 `0`、feature 第 1 轮索引 `0–1`）的 `>1100 ms` 尖峰均仅出现在切换倍速回跳 `0.3s` 后的第 0–1 帧（合成帧暂残留上一倍速结尾解码帧），双方行为一致。
- 结论：当前分支相对完整基线 `67cb1cc` 无稳定性能劣化，无需修改生产代码。

### `miacode-skins.rcc` HTTP Brotli 实测对照（顺序 4）

在不改动 `build-devtools/preview-static` 文件内容的前提下，对比基线静态服务（`rcc-identity`，仅 `.wasm`/`.js` 返回 `br`）与对 `/renderer/miacode-skins.rcc` 启用 Brotli q9 的服务（`skins-rcc-br`，`miacode-slides.rcc` 与 `miacode-hud.rcc` 保持 `identity`）。固定谱面、内存媒体与空缓存下，Chromium 与 Firefox 全部 12 组均实测播放超过 `0.3s` 且 0 错误、`miacode-skins.rcc` 解码字节精确匹配 `3,847,546` B（另测 Brotli q5 离线体积为 `2,519,807` B，q9 为 `2,490,425` B）：

| 浏览器 | HUD 场景 | `rcc-identity` 总传输（B） | `skins-rcc-br` 总传输（B） | `miacode-skins.rcc` 响应编码 / 传输（B） | 节省流量 |
| --- | --- | ---: | ---: | --- | ---: |
| Chromium | 默认（`controls: true`） | `20,456,555` | `19,099,434` | `br` / `2,490,725` | `1,357,121` B（`1.294 MiB`） |
| Chromium | 显式关闭（`controls: false`） | `16,766,965` | `15,409,844` | `br` / `2,490,725` | `1,357,121` B（`1.294 MiB`） |
| Chromium | 显式开启（`controls: false`） | `20,424,961` | `19,067,840` | `br` / `2,490,725` | `1,357,121` B（`1.294 MiB`） |
| Firefox | 默认（`controls: true`） | `20,478,704` | `19,121,583` | `br` / `2,490,725` | `1,357,121` B（`1.294 MiB`） |
| Firefox | 显式关闭（`controls: false`） | `16,789,114` | `15,431,993` | `br` / `2,490,725` | `1,357,121` B（`1.294 MiB`） |
| Firefox | 显式开启（`controls: false`） | `20,447,110` | `19,089,989` | `br` / `2,490,725` | `1,357,121` B（`1.294 MiB`） |

结论：对 `miacode-skins.rcc` 启用 HTTP Brotli 可在关 HUD 时将冷加载降至约 `14.7 MiB`、在默认/开 HUD 时降至约 `18.2 MiB`，且 SHA-256 校验与 Qt 资源注册正常。是否将其纳入预压缩生成或静态服务端配置，待用户确认。

### 低速 PV 配对复测结果

使用同一版 Chrome 和同一份测试代码交替运行完整基线与当前 feature。两组使用同一个 WASM SHA-256。验收上限仍为 16.67 ms，测试遇到首个失败倍速会结束本次运行。

| 运行 | 0.25 倍速峰值 | 0.25 倍速超阈值帧数 | 首个失败倍速 |
| --- | ---: | ---: | --- |
| 基线 1 | 52.67 ms | 12/216 | 0.25 倍 |
| 当前 1 | 14.00 ms | 0/217 | 1.5 倍，峰值 20.67 ms |
| 当前 2 | 42.00 ms | 8/218 | 0.25 倍 |
| 基线 2 | 44.67 ms | 9/218 | 0.25 倍 |
| 基线 3 | 52.67 ms | 8/218 | 0.25 倍 |
| 当前 3 | 11.33 ms | 0/217 | 1.5 倍，峰值 21.11 ms |

0.25 倍速的六次复测没有重现当前分支的稳定劣化。严格同步整组用例仍未通过。基线三轮在 0.25 倍速中止，因此当前分支在 1.5 倍速的两次超限仍缺少同速基线对照。后续先记录两组各倍速的结果，再判定是否需要调整生产代码。原始结果位于 `build-devtools/preview-validation/pv-sync-paired/`。

另做了一组诊断采样，双方均覆盖 8 个倍速，沿用原阈值并在结束时汇总失败。1.5 倍速基线峰值为 16.67 ms，当前为 18.00 ms（1 帧超阈值）。基线和当前均在 1.75、2 倍速出现超限。1.5 倍速在当前分支多轮出现超限，但目前只有一轮同速基线数据，后续需要对照启动寻址后的帧到达和合成时序，才能定位原因。两份完整记录为 `baseline-all-rates/results.json` 与 `feature-all-rates/results.json`。

另对主交付目录中的三个 RCC 原件在内存中试压缩。Brotli 质量 5 下，`miacode-skins.rcc` 从 3,847,546 降至 2,519,807 字节，其余两个 RCC 均略微增大。后续若测 HTTP 压缩，先只针对皮肤 RCC，记录实际响应编码与空缓存传输字节。这里的结果是离线编码体积，不是网络实测。

## 阶段一 CI 结果与阶段二开发验证记录

### 阶段一 CI（Run `47264603632`）与 WebKit 排查结果

- 提交 `aeb2314f135e863ce65f33c3c40ad6d7c6e9ad72` 推送至 `origin/feature/lightweight-player-phase-one` 后触发 GitHub Actions Run `47264603632`（https://github.com/Team-MiaCode/MiaView_Web/actions/runs/47264603632）：
  - **通过（`success`）**：`source-checks`、`build-preview`、`ui-acceptance`、`functional-acceptance (chromium)`、`lightweight-preview-acceptance (chromium)`、`lightweight-preview-acceptance (firefox)`。
  - **失败（`failure`）**：
    - `lightweight-preview-acceptance (webkit)`（Job `144815332642`）在步骤 11（`Validate the static player and SDK demo`）退出码 1（步骤 12 已上传 artifact `lightweight-preview-webkit`）。
    - `functional-acceptance (firefox)`（Job `144815332550`）在步骤 11（`Validate editor functions and creator workflow`）失败（步骤 10 `Validate browser audio clock` 通过）。
- 本地安装 Playwright WebKit 26.5（`webkit-2336`）复现 `test:preview-static` 显示：Windows 版 Playwright WebKit 宿主环境 `AudioContext` 与 `OfflineAudioContext` 均为 `undefined`，`/index.html` 入口页与 Qt WebGL2 画布初始化通过，在 `exerciseSdk` 调用 `preview.load()` 时于 `renderer/player-engine.mjs:750` 抛出 `Error: 当前浏览器需要启用 WebAudio 才能播放谱面`。Linux CI 的两项失败已通过原始日志定位，见文末补充记录。

### 阶段二实现范围（`MIAVIEW_PREVIEW_ONLY=ON`，已提交 `5b1a95e` 并由 `b09d6d4` 接入 CI）

- **原生构建与宏隔离**：
  - `native/CMakeLists.txt` 新增 `option(MIAVIEW_PREVIEW_ONLY ... OFF)`；开启后仅查找 `Qt6 Core Gui Quick Qml ShaderTools`（剥离 `QuickEffects` 与 `Svg`），跳过 `miaview_timeline`、`miaview_editor`、`miacode-analysis`、`web_export`（`miacode-export.rcc`）、`web_intro_shaders`、非预览桥接源码以及 `Qt6::Svg` / `Qt6::effectsplugin` / `Qt6::quickwindow` / `Qt6::QSvgPlugin`，仅链接 `miacode_preview_quick` 与 `miacode_preview_quickplugin` 并定义 `MIAVIEW_PREVIEW_ONLY=1`。
  - `native/browser-host.cpp` 对非预览导出符号、全局对象（`exportScene`、`coverScene`、`editor`、`touchInput`、`latency`、`timeline`）及 `main()` 导出渲染器添加 `#if !defined(MIAVIEW_PREVIEW_ONLY)` 隔离，保留预览必需导出与 `miacode_register_resource`。
  - `native/document-bridge.cpp` 对 `BookmarkCommentSyntax.h` 与 `bookmarksForDifficulty()` 加宏隔离（返回空），保留 `ChartWorkspace`、`miacode_load` 与 `selectDifficulty` 路径；`native/preferences-bridge.{h,cpp}` 对 `AppBackgroundSettings.h` 与 `webBackgroundSettings()` 加宏隔离，保留字体导入与 HUD 字体接口。
- **JS 与打包/校验适配**：
  - `renderer/player-engine.mjs` 为 `miacode_touch_pointer`、`miacode_latency_samples` 与 `miacode_waveform_begin` 增加 `hasNative(name)` 守卫。
  - `scripts/sync-theme.mjs` 支持传入输出目录参数；`scripts/build-identity.mjs`、`native/artifacts.mjs`、`native/build.mjs`、`scripts/sync-products.mjs`、`scripts/verify.mjs` 与 `tests/product-closure.mjs` 新增 `profile = "preview-only"` 与 `--preview-runtime=<dir>`（默认编译目录 `build-devtools/native-preview`，输出目录 `build-devtools/preview-runtime`，身份版本 `miaview-web-2-e11227e24ff1`）。
  - `tests/preview-static-smoke.mjs` 新增 `MIAVIEW_SDK_DEMO`、`MIAVIEW_VALIDATION_DIR` 环境变量支持及 `webkitOfflineAudioContext` 兼容。

### 阶段二与阶段一体积及冷加载对比

| 产物 / 指标 | 阶段一 | 阶段二 | 变化 |
| --- | ---: | ---: | ---: |
| `miacode-preview.wasm` | 22,928,835 B | 21,935,253 B | -993,582 B（-0.95 MiB） |
| `miacode-preview.wasm.br` | 6,955,001 B | 6,582,238 B | -372,763 B（-0.36 MiB） |
| `miacode-preview.wasm.gz` | 8,433,990 B | 8,005,459 B | -428,531 B（-0.41 MiB） |
| `miacode-preview.js` | 250,483 B | 247,496 B | -2,987 B |
| `preview-static` (`dual`) | 56,163,994 B (53.56 MiB) | 54,365,466 B (51.85 MiB) | -1,798,528 B（-1.72 MiB） |
| `preview-static-br` (`br`) | 47,671,065 B (45.46 MiB) | 46,301,621 B (44.16 MiB) | -1,369,444 B（-1.31 MiB） |
| `preview-static-none` (`none`) | 38,170,716 B (36.40 MiB) | 37,174,508 B (35.45 MiB) | -996,208 B（-0.95 MiB） |
| `products/preview` | 65,685,575 B (62.64 MiB) | 63,891,916 B (60.93 MiB) | -1,793,659 B（-1.71 MiB） |
| `sdk-preview-demo` | 56,171,565 B (53.57 MiB) | 54,373,037 B (51.85 MiB) | -1,798,528 B（-1.72 MiB） |
| Chromium 冷加载 `default` HUD | 19,099,595 B | 18,726,760 B | -372,835 B（`br` + `identity`） |
| Chromium 冷加载 `off` HUD | 15,410,005 B | 15,037,170 B | -372,835 B |
| Chromium 冷加载 `on` HUD | 19,068,001 B | 18,695,166 B | -372,835 B |
| Firefox 冷加载 `default` HUD | 19,121,744 B | 18,748,909 B | -372,835 B |
| Firefox 冷加载 `off` HUD | 15,432,154 B | 15,059,319 B | -372,835 B |
| Firefox 冷加载 `on` HUD | 19,090,150 B | 18,717,315 B | -372,835 B |

### 阶段二本地验证结果

- **完整编辑器兼容性**：在隔离宏改动后重新执行 `node native/build.mjs`（`MIAVIEW_PREVIEW_ONLY=OFF`，合入 `WebEditorDev` 前快照版本 `miaview-web-2-3d5d2f6b43f6`；合入 `ad811b8` 后当前本地身份为 `miaview-web-2-0fba41adb420`）并通过 `npm run check:source`。
- **产品与静态闭包**：`npm run sync:products -- --runtime --preview-runtime=build-devtools/preview-runtime --output=build-devtools/products-phase2` 及 `MIACODE_PRODUCTS_ROOT=build-devtools/products-phase2 npm run check:products` 通过（`editor: 335`、`preview: 154`）；三档静态包均通过 `verifyPreviewStatic`（各 `105` 项引用校验通过）。
- **仓库、单测与类型**：`npm run check:repo`、`npm test`（阶段二合入前快照 `141/141`，合入 `WebEditorDev` 后当前基线实测 `174/174`）、`npm run check:types` 均通过。
- **浏览器冷加载与音频校验**（报告位于 `build-devtools/preview-validation/phase2/{chromium,firefox}.json`）：Chromium 与 Firefox 的 `/index.html`、SDK demo、`default/off/on` HUD、`wasmEncoding: "br"`、`skinsEncoding: "br"`、PV 软件解码、难度切换与禁用编辑方法拒止全数通过；7 个 MP3 音效最大起音误差 ±1 ms、解码时长差 0 ms。
- **桌面端逐帧视觉对照**：`MIAVIEW_STATIC_PARITY_ROOT=build-devtools/preview-static-phase2` 下运行 `npm run test:preview-parity`，全数 31 个用例（DX/SD 各流速模式、firework、`wide`/`free`、HUD 组合）通过；noteCount 与 6 项统计完全一致，全部用例 `staticToWeb` 通道误差均为 `0`，`staticToNative` 与 `webToNative` 完全相等。

### 阶段二复现命令、未提交改动与遗留事项

```sh
node native/build.mjs --preview-only
node native/build.mjs
npm run check:source
npm run sync:products -- --runtime --preview-runtime=build-devtools/preview-runtime --output=build-devtools/products-phase2
MIACODE_PRODUCTS_ROOT=build-devtools/products-phase2 npm run check:products
node scripts/build-preview-static.mjs build-devtools/products-phase2/preview build-devtools/preview-static-phase2 dual
node scripts/build-preview-static.mjs build-devtools/products-phase2/preview build-devtools/preview-static-phase2-br br
node scripts/build-preview-static.mjs build-devtools/products-phase2/preview build-devtools/preview-static-phase2-none none
node scripts/build-sdk-preview-demo.mjs build-devtools/products-phase2/preview build-devtools/sdk-preview-demo-phase2 .
```

- **初始提交改动（`5b1a95e`，共 14 个文件）**：`native/CMakeLists.txt`、`native/browser-host.cpp`、`native/document-bridge.cpp`、`native/preferences-bridge.h`、`native/preferences-bridge.cpp`、`native/build.mjs`、`native/artifacts.mjs`、`renderer/player-engine.mjs`、`scripts/build-identity.mjs`、`scripts/sync-products.mjs`、`scripts/sync-theme.mjs`、`scripts/verify.mjs`、`tests/product-closure.mjs`、`tests/preview-static-smoke.mjs`。
- **后续收口状态**：
  1. 已将 `--preview-only` 构建流程接入 `.github/workflows/web.yml`（`b09d6d4`），并在本轮补齐跨分支兼容性检查与 `deploy-pages` 对 `lightweight-preview-acceptance` 的门禁依赖。
  2. Linux `functional-acceptance (firefox)` 在 `b09d6d4`（Run `49331134262`）与 `ef56959`（Run `49327392237`）曾出现间歇性失败；经 `9a70481`（加固软解关闭竞态与纯预览隔离命令）与 `f6f01ab`（跨分支兼容与部署门禁）推送后，Run `50980401399` 全数通过，同期 `origin/main` Run `50977658203` 亦全部通过。

## 阶段一 CI 失败补查

- Linux WebKit 的 [Job 144815332642](https://github.com/Team-MiaCode/MiaView_Web/actions/runs/47264603632/job/144815332642) 已完成入口与实际播放检查。旧用例在默认 HUD 首次采样时要求 WASM 响应为 `br`，实收 `gzip` 后中止，因此该次 CI 未测完三种 HUD、音效与 SDK demo。修订后的用例保留 Chromium 和 Firefox 的 Brotli 断言，并接受 WebKit 协商到 gzip 时，皮肤 RCC 使用可提供的 Brotli 或原始响应。
- 服务端单测已通过，覆盖 WASM gzip 解码及皮肤 RCC 对 Brotli 客户端返回 `br`、对仅支持 gzip 的客户端回退到原件。三条路径解码正文均与原件一致。本地 Chromium 和 Firefox 以现有阶段一双预压缩目录复跑，静态入口、三种 HUD、七个音效与 SDK demo 全通过。`check:source` 与 141 项单测也通过。浏览器报告位于 `build-devtools/preview-validation/ci-followup/`。
- Firefox 的 [Job 144815332550](https://github.com/Team-MiaCode/MiaView_Web/actions/runs/47264603632/job/144815332550) 于 `performance-core-smoke.mjs:108` 读取页面时报告 `Target crashed`。同一用例在本机 Firefox 单独复跑通过，Linux CI 结果仍需复核。
- 待用支持 WebAudio 的 WebKit 完整复跑修改后的用例。本次仅修改验收测试和交接记录，保留现有阶段二工作树差异。

## 阶段一远端三端验收

阶段一 feature 分支先后推送 `8ba4955` 与 `fad42a6`。第一次运行发现两个实际问题。WebKit 解码 MP3 后保留首尾填充，七个音效起音晚 23–25 ms。Chromium 与 Firefox 在解包后的版本化皮肤 RCC 上收到原件。第二次提交按原 WAV 的采样率、帧数和编码引入的前导样本裁齐解码结果，并在构建标识匹配时允许使用通过打包验证的压缩侧车。

[GitHub Actions Run 47350980984](https://github.com/Team-MiaCode/MiaView_Web/actions/runs/47350980984) 的轻量矩阵三端全部通过。报告存于 `build-devtools/preview-validation/ci-47350980984/`。

| 浏览器 | 默认 HUD | 关 HUD | 开 HUD | WASM / 皮肤 RCC 编码 | 最大起音 / 时长偏差 |
| --- | ---: | ---: | ---: | --- | --- |
| Chromium | 19,101,247 B | 15,411,704 B | 19,069,700 B | `br` / `br` | 1 ms / 0 ms |
| Firefox | 19,122,915 B | 15,433,372 B | 19,091,368 B | `br` / `br` | 1 ms / 0 ms |
| WebKit | 21,946,520 B | 18,256,977 B | 21,914,973 B | `gzip` / `identity` | 1 ms / 0.021 ms |

三个静态部署档位本地均通过闭包和体积校验。双预压缩 56,166,448 B，仅 Brotli 47,673,519 B，无预压缩 38,173,170 B。143 项单测、类型、源码校验以及本地 Chromium/Firefox 测试通过。

### 阶段二与主线同步更新（`ef56959` 及后续对齐）

- **合并 `origin/WebEditorDev`（`ad811b8`）**：合并提交 `ef56959` 已合入 `sfx/timing.json` + `decodeSoundEffect` 跨浏览器 MP3 时序校正、移除外部 `standalone-preview` 依赖并内嵌 `examples/sdk-preview/`、EdgeOne 25 MiB 打包脚本与编辑器近期修复。
- **CI、Pages 与脚本闭环对齐**：
  - `.github/workflows/web.yml` 已在 `build-preview`、`ui-acceptance` 与 `build-alternate-pages` 接入 `npm run build:native:preview` 与 `--preview-runtime=build-devtools/preview-runtime`，确保产出的独立预览包、静态部署包、SDK demo 与 Pages `/preview/` 均使用纯预览 `preview-only` WASM。
  - `scripts/build-pages.mjs` 在存在 `previewStatic` 时将 Pages 中 `examples/sdk-preview/` 指向 `../../preview/`，统一在线 SDK 接入站与轻量纯预览运行时。
  - `scripts/fetch-runtime.mjs` 与 `native/artifacts.mjs` 已支持拉取并验证 `product: "preview"`、`nativeBuildProfile: "preview-only"` 运行时；`scripts/sync-products.mjs` 对 `--preview-runtime` 增加强校验，并从预览产物 `previewScripts` 白名单移除 `test:analysis-worker`（主仓库 `package.json` 仍保留该脚本）。
  - `native/build.mjs` 对 `MIACODE_BUILD_DIR + --preview-only` 自动隔离至 `native-preview` 子目录；`package.json` 新增 `build:native:preview`；同步更新了 `README.md`、`products/preview/README.md` 与 `docs/PREVIEW_SDK_INTEGRATION_ZH.md`。

完整 CI 的源码、构建、编辑器 UI、Chromium 编辑器功能及三端轻量播放器任务通过。Firefox 编辑器功能首轮在性能用例报告 `Target crashed`，单独复跑 [Job 145115899562](https://github.com/Team-MiaCode/MiaView_Web/actions/runs/47350980984/job/145115899562) 在软件解码导出预览中再次报告同类崩溃，因此整轮 CI 仍为失败。改造前 `67cb1cc` 的 [Firefox 编辑器任务](https://github.com/Team-MiaCode/MiaView_Web/actions/runs/47254849755/job/144782813621) 也曾在软件解码导出用例报告 `Target crashed`。本机 Firefox 单独运行软件解码导出预览已通过。
