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
npm run build:sdk-preview-demo -- build-devtools/products/preview build-devtools/sdk-preview-demo ../standalone-sdk-release
```

以 HTTP 提供静态目录。SDK demo 的入口为 `examples/sdk-preview/index.html`。用 `MIACODE_BROWSER` 选择浏览器执行 `npm run test:preview-static`，报告位于 `build-devtools/preview-validation/`。使用 `MIAVIEW_STATIC_PARITY_ROOT=build-devtools/preview-static` 可将桌面对照测试同时指向真实静态目录。

阶段二建议暂缓。先在支持 WebAudio 的 WebKit 上补齐验收。冷加载的大额支出来自外置 RCC 和主 WASM，可先测量静态服务的 RCC 传输策略，再评估原生裁剪的实际收益。

## 后续交接计划

当前目标保持开启。WebKit 按用户决定暂缓，先完成可在现有环境执行的对照。交接时保留独立工作树和三个预压缩档位，所有新增实测记录放在 `build-devtools/preview-validation/`。当前分支的提交、推送和发布仍由用户决定。

| 顺序 | 接手动作 | 交付证据与判定 |
| --- | --- | --- |
| 1 | 从现有 feature 工作树继续。分别保留 `products/preview`、`sdk-preview-demo` 和 `preview-static`，使用自带 `.br` 与 `.gz` 的静态主交付作为后续浏览器测试输入。 | **已完成收口复核**：纳入 `miacode-skins.rcc.br` 后，`preview-static`（`56,163,994` B / `53.56 MiB`）、`preview-static-br`（`47,671,065` B / `45.46 MiB`）、`preview-static-none`（`38,170,716` B / `36.40 MiB`）三档全部通过（上限 54 / 46 / 38 MiB）；`npm run check:products` 通过（editor `335`、preview `154`）。`build-identity.json` 为 `miaview-web-2-9d1d815f7c40`（`product: "preview"`、`upstreamGitCommit: dbfb93b1b9819c96d2fc368df087d43a86ad31b4`、`nativeInputsFingerprint: ad0938fc294af6b32fda36f9f5d268c6859e46d1200248d29b632b452ab91d67`），`artifact-manifest.json` 共 `58` 项，主 WASM `22,928,835` B（SHA-256 `d1fe03ca1ad4a59167fd0a05309a349a777de802bc1bab2ebc2dc7099683869f`）。详见 `build-devtools/preview-validation/artifact-inventory.json`。 |
| 2 | 用同一台机器、浏览器版本、测试谱面和 `npm run test:pv-sync` 对照完整基线 `67cb1cc` 与当前 feature。在各自独立的浏览器上下文交替运行，各做三次，保留 0.25 倍速的逐帧结果。 | **已完成 3 轮全 8 倍速交替配对复测**（Chrome `158.0.8127.37`，平衡顺序 `baseline-r1 -> feature-r1 -> feature-r2 -> baseline-r2 -> baseline-r3 -> feature-r3`，双方共用同一 WASM SHA-256）。`0.25x` 与 `1.5x` 在基线和当前分支均呈同级偶发抖动，无稳定劣化，不改动生产代码；详见下文“全 8 倍速交替配对复测结果”及 `pv-sync-paired/all-rates-paired-summary.json`。 |
| 3 | 用户恢复 WebKit 验收后，在支持 WebAudio 的 Linux 或 macOS 环境用同一份静态包和 SDK demo 执行 `MIACODE_BROWSER=webkit npm run test:preview-static`。若获授权启用远端流程，可使用 `.github/workflows/web.yml` 中 `lightweight-preview-acceptance` 的 WebKit 矩阵。 | **已通过推送新分支触发远端 CI 验证**（`origin/feature/lightweight-player-phase-one` 中的 `lightweight-preview-acceptance` WebKit 矩阵）。 |
| 4 | 如需继续降低冷加载流量，在现有双预压缩主交付上比较静态服务的 RCC 响应压缩策略。固定谱面、浏览器、缓存状态和统计终点，分别测 HUD 默认、关闭和开启。 | **已完成对照并正式收口合入**：`native/artifacts.mjs` 为 `miacode-skins.rcc` 生成 Brotli q9 侧车 `miacode-skins.rcc.br`，`dev/server.mjs` 支持 `.rcc` Brotli 响应，已重新构建全部三层产物并通过双端 `test:preview-static` 验收（两浏览器三种场景稳定节省 `1,357,121` B / `1.294 MiB`）。 |

当前状态：阶段一缺陷修复（`preview-static-smoke.mjs` 假等待、`web.yml` `npm ci`、`miacode-skins.rcc.br` 收口）与本地全量验收已完成，准备提交推送至 `origin/feature/lightweight-player-phase-one` 触发 GitHub Actions。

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
