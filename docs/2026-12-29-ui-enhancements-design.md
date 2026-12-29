# WhisperX 桌面 UI 增强设计报告

日期：2026-12-29

范围：`electron/` 目录。本文档是 [2026-12-29-electron-local-transcription-design.md](./2026-12-29-electron-local-transcription-design.md) 的后续，不改变其核心决策：Electron 主进程以子进程方式驱动现有 WhisperX CLI、音频不上传不复制、renderer 无 Node/文件系统/子进程权限、环境探针不加载模型不下载权重。本报告只输出设计，不包含实施。

## 意图

四项体验增强：宽屏自适应布局、右下角系统监控浮框、任务进度与预估剩余时间、设置页改版（通用/环境配置/关于 + 一键诊断）。目的都是让桌面端在真实使用（大窗口、长任务、环境排障）里可读、可等待、可自查。

## 需求评估

| # | 需求 | 结论 | 关键事实 |
|---|------|------|----------|
| 1 | 点击窗口放大，页面未随放大 | 可行，纯布局问题 | `.app-shell` 写死 `max-width: 1060px` 居中（`styles.css:149`）；断点只有 840px/560px 两个"变窄"方向；日志区高度被 `clamp(160px, 21vh, 210px)` 压住（`styles.css:1291`），大窗口下两边空白、日志区很矮 |
| 2 | 右下角监控浮框（CPU/GPU/内存/显存） | 可行，不新增 Python 依赖 | CPU/内存可用 Electron/Node 内置 API 采样；GPU 利用率与显存用 `nvidia-smi`（NVIDIA 驱动自带，本机已验证：RTX 3070，可取利用率与显存占用）。项目 `.venv` 无 psutil/pynvml，向用户环境加依赖违背既有约束，不采用 |
| 3 | 已用时间 + 预估剩余时间 + 进度条体现进度 | 可行，需启用 CLI 自带参数 | WhisperX CLI 有 `--print_progress`（`whisperx/__main__.py:80`），开启后在转写与对齐阶段输出真实百分比行 `Progress: X.XX%...`（`whisperx/asr.py:393`、`whisperx/alignment.py:203`）；当前 `buildCliArgs` 未启用（`electron/main/cli.js:90`）。已用时间已有（`app.js:830`），进度条当前是纯动画不定条（`styles.css:1105`）。模型加载、VAD、说话人分离、写文件四个阶段 CLI 无任何数字输出 |
| 4 | 设置页重写为 通用/环境配置/关于 + 一键诊断 | 可行 | 现在是单页"本地运行环境"对话框（`index.html:209`），已有 Python/WhisperX/ffmpeg 三项检查（`environment.js`），可在此之上扩展诊断项 |

## 目标

- 最大化/拉宽窗口后页面利用可用宽度：宽屏下双栏布局，日志区显著变高。
- 常驻右下角监控浮框：CPU 占用、内存占用、GPU 利用率、显存占用，可折叠、可经顶栏或设置关闭，占用可见。
- 转写与对齐阶段显示真实百分比进度条；显示已用时间与预估剩余时间。
- 设置页分为通用、环境配置、关于三页签；环境配置提供一键诊断，输出逐项通过/警告/失败与修复提示。
- 不引入新的 Python 依赖，不修改用户环境，不改 WhisperX 源码。

## 非目标

- 说话人分离阶段的百分比：CLI 未把 `progress_callback` 接到 `DiarizationPipeline`（`whisperx/transcribe.py:222`），接入需要改 WhisperX 源码，超出范围；该阶段保持不定进度。
- AMD/Intel 显卡指标：无类似 nvidia-smi 的标准命令行；浮框显示"不可用"。
- 每核 CPU 明细、指标历史曲线、监控数据落盘。
- 新增 WhisperX CLI 参数面板（batch_size、compute_type 等仍维持首版集合）。
- 设置从对话框迁移为独立窗口或整页视图。
- 监控浮框拖拽换位、多显示器独立摆放。

## 约束与现状

- 主进程负责一切文件系统与子进程操作，renderer 只通过 `preload.js` 的窄化 API 访问（`preload.js:21`）；CSP 为 `default-src 'none'`，新增数据一律走 IPC 而非网络。
- 日志按行缓冲、上限 `LIMITS.logLines`（`controller.js:694`），Progress 行若照常写入会淹没日志，需要单独通路。
- 设置存储 `SettingsStore` 当前仅 `{ pythonPath }`（`settings.js`），需扩展但保持向后兼容。
- 状态快照经 `ui:state` 广播，任务状态含 `startedAt/finishedAt`；阶段由 `inferPhase` 按日志行推断（`cli.js:158`），以进程退出码判定成败。
- CLI 布尔参数用 `str2bool`，只接受首字母大写的 `True`/`False` 字面量（`whisperx/utils.py:173`）。
- `--print_progress` 未传时默认 False；转写阶段输出 0→100%，随后对齐阶段**重新**从 0→100%（`combined_progress` 是 Python API 参数，CLI 未暴露）。百分比语义是"当前阶段内进度"。

## 方案比较

### 1. 宽屏布局

- **A1 宽屏双栏（采用）**：上限提到 ~1600px，新增 `@media (min-width: 1280px)` 断点把 `.workspace` 从单列改为两栏网格（配置卡片约 2fr、运行卡片约 3fr），配置卡片内选项网格收窄为纵向堆叠，日志区高度上限在该断点显著放大（如 `clamp(200px, 40vh, 520px)`）。代价：CSS 改动中等、需要验证窄窗不回归。收益：大窗口日志区高度差数倍。
- **A2 只放宽上限**：把 `max-width` 提到 ~1400px，维持单列。改动最小，但日志区依然矮，大窗口体验改善有限。不采用。

### 2. 监控数据源

- **C1 Electron 内置 + nvidia-smi（采用）**：主进程 `MonitorService` 定时采样。CPU%：`os.cpus()` 两次采样差值（busy/total）聚合；内存：`os.totalmem()/os.freemem()`；GPU/显存：`execFile('nvidia-smi', ['--query-gpu=utilization.gpu,memory.used,memory.total', '--format=csv,noheader,nounits'])`。零依赖、固定 argv 无 shell 注入面。代价：非 NVIDIA 显卡无 GPU 数据（显示"不可用"）。
- **C2 PowerShell/WMI 计数器**：每次采样都要起 `powershell.exe` 子进程（百毫秒级、2s 一次过于频繁），输出受系统区域设置影响，GPU 覆盖与 C1 相同。不采用。
- **C3 向用户 venv 加 psutil/pynvml**：指标最全，但违背"不修改用户环境、不加 Python 依赖"约束。不采用。

### 3. 进度与剩余时间

- **B1 启用 `--print_progress True`（采用）**：参数数组固定加入该参数；主进程解析 `Progress:` 行，按当前阶段归档为阶段内百分比；进度条在有百分比时变定值条，否则维持现有不定动画；剩余时间只在有新鲜百分比时给出。代价：修改了原设计文档"不承诺精确百分比"的约束（该约束针对的是无数据来源时的伪造，现在有了真实数据源，承诺被真实数据替代，文档随之更新）。
- **B2 维持不定条 + 仅阶段标签**：无改动，但"预估剩余时间"永远无法给出。不采用。

### 4. 设置页

- **D1 现有对话框改三页签（采用）**：复用 `<dialog>` 与现有样式语言，头部加页签，正文按页签切换。改动集中在 `index.html`/`app.js`/`styles.css`，行为约束（任务运行中禁改环境）可延续。
- **D2 独立设置窗口/整页**：视觉改动大，与现有单页工作区风格不一致，收益低。不采用。

## 功能与行为

### 1. 宽屏自适应布局

- `.app-shell` 在 ≥1280px 视口下 `max-width: 1600px`；小于该宽度维持现状（1060px 居中）。
- ≥1280px 时 `.workspace` 改为两栏网格：左栏配置卡片（音频选择、选项、开始/停止），右栏运行卡片（状态、进度、日志）。右栏日志区高度上限放宽到 `clamp(200px, 40vh, 520px)` 量级，让长任务日志一屏可读。
- 配置卡片在窄栏（≈40% 宽）下的选项网格按 ≤840px 断点的两列规则排布；说话人人数、输出目录行随卡片宽自适应。
- 新断点只做加宽，不动现有 ≤840px/≤560px 规则；窄窗行为不回归。
- 监控浮框为视口固定定位，不参与 `.app-shell` 布局。

### 2. 监控浮框

新模块 `electron/main/monitor.js`，`MonitorService` 类，主进程单例：

- 采样周期 2s（常量，进 `catalog.js` LIMITS）。每个周期：`os.cpus()` 与上次快照求差聚合出系统 CPU%；`os.totalmem()/os.freemem()` 得内存；GPU 项调用 nvidia-smi。
- nvidia-smi 启动时探测一次；失败标记不可用并每 30s 重试（覆盖驱动后装的场景）。单次调用 1.5s 超时，上一轮未返回则跳过本轮（单飞，不堆积子进程）。
- 数据经 `ui:monitor` 频道广播给 renderer：`{ cpuPercent, memUsedBytes, memTotalBytes, gpu: { available, utilPercent, memUsedMiB, memTotalMiB } | null }`，数值取整由 renderer 负责。
- 窗口最小化或隐藏时跳过采样（`win.isMinimized()` 检查），恢复后自动续采。
- 开关：顶栏图标按钮 + 设置页通用页签复选项，状态持久化为 `monitorEnabled`（默认开）。关闭后主进程停发广播并停掉 nvidia-smi 子进程调用，renderer 隐藏浮框。
- 浮框外观：右下角 `fixed`（16px 边距），半透明卡片，浮框上只有折叠/展开一个操作，**不提供"关闭"按钮**（核查后已定：避免"关了浮框却仍在后台采样"与"关一次就永久消失"两种歧义）。不再显示走顶栏按钮或设置页开关，二者是同一持久化状态 `monitorEnabled`。折叠态一行摘要 `CPU 23% · 内存 61%`；展开态四行：CPU 占用 %、内存 已用/总量 + 迷你条、GPU 利用率 %、显存 已用/总量 + 迷你条。GPU 不可用时 GPU/显存两行显示"不可用"并置灰。不做拖拽。

### 3. 进度与剩余时间

主进程：

- `buildCliArgs` 固定追加 `--print_progress True`（字面量必须为首字母大写 `True`）。
- `cli.js` 新增 `parseProgressLine(line)`：剥离日志前缀后匹配 `/^Progress:\s*([\d.]+)%/`，命中返回数字，否则 null。`Progress:` 行**不写入**日志视图（避免刷掉 `logLines` 上限内的有效日志），只走状态通路。
- `controller._handleRunLine`：命中进度行时，**仅当 `inferPhase` 当前阶段为 `transcribing` 或 `aligning`** 才更新 `task.progress = { percent, phase, stageStartedAt, updatedAt }`；其余阶段（loading/VAD/diarizing/写文件）到达的进度行直接丢弃（核查后已定：阶段尚未推断到位时先到的进度行不采纳，保证这些阶段按验收标准保持不定进度）。阶段变化（`inferPhase` 换相）时清空 percent 并记录新阶段的 `stageStartedAt`，避免把转写的 90% 误挂到对齐头上；若新阶段的进度行先到而 `stageStartedAt` 尚未记录，以该进度行为准补记。任务重置时清空。
- 状态快照 `_snapshot` 携带 `task.progress`。

renderer：

- 进度条：有 `percent` 时为定值条（`aria-valuenow/min/max`、宽度百分比），阶段无百分比时维持现有滑动动画不定条；停止状态沿用 warn 色调。
- 状态胶囊可带百分比：`转写中 63%`。
- 已用时间行扩展为 `已运行 2:14 · 预计剩余 ~1:20`。
- 预估剩余时间规则（按用户确认）：仅当存在**新鲜的**百分比（最近 15s 内收到过进度行）时显示，`剩余 ≈ 阶段已用时长 × (100 − p) / p`，阶段已用时长 = `now − stageStartedAt`（核查后已定：ETA 按**阶段内**时长计算而非任务总时长——转写 100% 后对齐从 0 重新计，用总时长会把对齐阶段算错）；刷新随状态广播（约 2s 一档），`p < 1%` 时不显示。界面上 `已运行` 时钟保持任务总时长、不随阶段重置，ETA 单独按阶段计算。加载模型、VAD、说话人分离、写文件阶段显示 `预计剩余 —`。任务结束后只显示 `耗时`，与现状一致。
- 百分比行的显示口径：进度条、胶囊、ETA 全部用同一份 `task.progress`，不二次伪造（如按音频时长折算）。

### 4. 设置页改版

`#settings-dialog` 头部加三页签：通用 / 环境配置 / 关于；正文按页签切换；保留底部"完成"。

- **通用**：现有"行为说明"清单迁移至此（默认输出目录、同名结果确认、模型下载说明、停止任务语义）；新增"显示监控浮框"复选项，即时生效并持久化，任务运行中也允许切换。
- **环境配置**：保留现有环境状态卡片（三项检查 + 重新检查）与 Python 解释器选择；新增**一键诊断**按钮（`btn-run-diagnostics`）。
  - 诊断项（扩展现有 `environment.js` 探针，全部不加载模型、不下载权重）：
    1. Python 解释器可运行与版本（探针输出已有通道）；
    2. WhisperX CLI 可导入 + 版本（`importlib.metadata.version("whisperx")`）；
    3. ffmpeg 版本与命中路径；
    4. GPU/CUDA：探针执行 `torch.cuda.is_available()`，可用时输出设备名；CUDNN 相关失败时提示参考 `CUDNN_TROUBLESHOOTING.md`；
    5. nvidia-smi 可用性（与监控模块共用探测结果）；
    6. 输出目录磁盘剩余空间（`fs.statfs`，不可用时该项降级为"跳过"）；
    7. HF_TOKEN 是否已设置（仅布尔，不显示、不记录值）。
  - 输出为逐项列表：通过 ✓ / 警告 ⚠ / 失败 ✗ + 明细 + 修复提示。按需运行，结果只在会话内保留，不落盘；任务运行中禁用（与现有环境操作一致）。
- **关于**：应用名与版本（`app.getVersion()`）、Electron/Node/Chrome 版本（`process.versions`）、WhisperX 版本与 Python 版本（复用探针）、隐私声明（音频不上传不复制）、WhisperX 上游项目与许可信息。
- 打开入口与默认页签：顶栏设置按钮 → 通用页签；环境横幅"去设置" → 环境配置页签。
- 任务运行中：允许打开对话框查看关于/通用；环境配置页内的可变更操作（选择/重置 Python、重新检查、一键诊断）禁用。

## 数据与接口

- `preload.js` 新增：`setMonitorEnabled(enabled)`、`runDiagnostics()`、`onMonitor(cb)`；`getState` 快照中 `settings.monitorEnabled` 随 `ui:state` 下发，保证开关初始态一致。
- `SettingsStore`：`{ pythonPath, monitorEnabled }`，版本保持 1，`monitorEnabled` 缺省视为 true；保存时归一化布尔。
- `main.js`：注册新 IPC handler、创建 `MonitorService` 并把窗口事件（minimize/restore/hide/show）接给采样暂停、关闭窗口时随进程一并结束（无独立常驻进程）。
- 新增 IPC 全部为既有模式（invoke/broadcast + preload 白名单），不放松 CSP 与 context isolation。

## 安全与隐私

- nvidia-smi 调用 argv 固定、`execFile` 无 shell、超时兜底，输出仅数值，不写日志。
- 诊断探针不加载模型、不下载权重、不暴露 HF_TOKEN 值；诊断结果只进 UI，不落盘。
- 监控/诊断 IPC 载荷只含数值与状态字符串，renderer 仍无文件系统与子进程能力。

## 测试与验收

测试沿用 `node --test`（`electron/test/`）：

- `cli.test.js`：argv 含 `--print_progress True`；`parseProgressLine` 对合法/非法/带前缀行的判定。
- `controller.test.js`：进度行更新 `task.progress` 且不进日志；loading/VAD/diarize 阶段到达的进度行被丢弃；阶段切换清空 percent 并重记 `stageStartedAt`；任务重置清空。
- `settings.test.js`：`monitorEnabled` 缺省/保存/非法值归一化。
- 新增 `monitor.test.js`：注入假 os 采样与假 nvidia-smi runner，验证聚合值、不可用降级、单飞跳过、禁用后停采。
- `environment.test.js`：诊断探针在 CUDA 可用/不可用、ffmpeg 缺失、statfs 失败等路径下的报告形状。

验收标准：

- 最大化窗口（≥1280px）后页面铺满到 1600px 上限、双栏布局生效，日志区高度显著增加；≤840px 窄窗行为与现状一致。
- 浮框显示 CPU/内存，NVIDIA 机器上显示 GPU 利用率与显存；浮框本身仅折叠/展开，关闭走顶栏或设置开关，二者同步且重启后保持。
- 转写、对齐阶段进度条按真实百分比推进，状态胶囊带百分比；已用时间旁显示预估剩余时间；无百分比阶段显示"—"且进度条为不定动画；结束态只显示耗时。
- 一键诊断输出七项结果，CUDA 缺失、ffmpeg 缺失、输出目录不可写等场景给出失败与修复提示；诊断不触发模型下载。
- 任务运行中设置对话框可打开，环境变更操作禁用；监控开关在运行中可切换且生效。
- 全部新增 IPC 走 preload 白名单，CSP 不变。

## 留给实现者的决定

- 两栏精确比例与断点数值（设计给出 2fr/3fr、1280px 起点，可按视觉微调）。
- 日志区高度上限定值、浮框折叠动画细节、页签切换样式。
- ETA 刷新节流的实现位置（状态广播间隔即节拍，无需独立定时器）。
- `catalog.js` 中监控采样周期常量的归位与命名。
- 诊断报告的文案与修复提示措辞。
- `fs.statfs` 之外的磁盘检查降级路径（Node 22 支持，预期无需降级）。
