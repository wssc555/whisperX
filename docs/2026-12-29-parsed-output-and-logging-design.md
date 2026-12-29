# WhisperX 桌面端解析输出框与文件日志设计报告

日期：2026-12-29

范围：`electron/` 目录。本文档是 [2026-12-29-electron-local-transcription-design.md](./2026-12-29-electron-local-transcription-design.md) 与 [2026-12-29-ui-enhancements-design.md](./2026-12-29-ui-enhancements-design.md) 的后续，保持其核心决策不变：主进程负责文件系统与子进程，renderer 只通过 `preload.js` 的窄化 API 访问，CSP 不放松，不新增 Python 依赖，不修改 WhisperX 源码。本报告只输出设计与评估，不包含实施。

## 意图

两项需求：

1. 在界面右侧增加一个“解析输出”框，只有在输出格式包含 TXT（`txt` 或 `all`）时才显示；转写过程中边解析边显示段落文本，完成后以最终 TXT 文件校准；文本自动换行。
2. 设置里增加“日志位置”和“记录级别”；日志默认放在安装目录的 `logs` 下，每天生成一个新文件，文件名以年月日命名。

目的：转写结果不必再打开输出目录里的 txt 文件就能直接阅读；应用和转写运行记录有可长期保留的落盘文件，便于排查问题和回溯历史任务。

> 用户确认（2026-12-29）：解析输出采用“边转边看”，`all` 输出格式同样显示解析输出框。本报告只更新设计，不实施。

## 需求评估

| # | 需求 | 结论 | 关键事实 |
|---|------|------|----------|
| 1 | 右侧增加解析输出框，输出格式含 txt 时显示；边转边看，完成后以 TXT 文件校准；自动换行 | 可行，纯 Electron 改动 | WhisperX 转写时会为每个 VAD 段打印 `Transcript: [起 --> 止] 文本`（`whisperx/asr.py:404-405`，受 `--verbose` 控制，默认 `True`，`whisperx/__main__.py:27`）；最终结果文件在全部阶段结束后才统一写出（`whisperx/transcribe.py:239-242`），TXT 每段一行、有说话人时带 `[speaker]: ` 前缀（`whisperx/utils.py:235-245`），路径为 `<output_dir>/<音频文件名>.<扩展名>`（`whisperx/utils.py:221-229`）。当前右侧运行卡片在 `electron/renderer/index.html:169-220`，日志区样式在 `electron/renderer/styles.css:1321-1385`。 |
| 2 | 设置里增加日志位置与记录级别；默认安装目录 `logs`；每天一个以年月日命名的文件 | 可行，需在主进程新增文件日志模块 | 目前 Electron 端完全没有文件日志，只有 7 处 `console.error`（`controller.js:181`，`main.js:76,178,252,271,311,317`）；界面“运行日志”只在内存保留最多 1000 行（`catalog.js:188` `LIMITS.logLines`），重启即丢失。WhisperX 的 `setup_logging(level, log_file)` 支持写文件（`whisperx/log_utils.py:9-49`），但 CLI 没有暴露 `log_file` 参数，无法复用。 |
| 3 | 记录级别是否同时控制 WhisperX 的 `--log-level` | 不采用，只控制写入文件的记录级别 | 当前 `buildCliArgs` 固定传 `--log-level info`（`electron/main/cli.js:125-126`）。若改成 `warning`/`error`，WhisperX 输出的 `Performing transcription...`、`Performing alignment...`、`Performing diarization...` 等 INFO 行会消失，`inferPhase`（`cli.js:181-214`）无法识别阶段，进度条百分比和界面日志都会退化。 |

## 目标

- 右栏运行卡片中新增“解析输出”区域：
  - 当前输出格式为 `txt` 或 `all`（即输出包含 TXT）时显示；选择 `srt`/`vtt`/`tsv`/`json`/`aud` 时完全隐藏。
  - 任务运行中实时解析 WhisperX 输出的 `Transcript:` 行并逐段显示；任务成功结束后自动读取本次生成的 `<音频文件名>.txt` 并整体替换为最终文本（边界见下文）。
  - 长行自动换行、区域可滚动、文本可选中复制；不使用 `innerHTML` 渲染文本；超长文件有上限与截断提示。
- 设置 → 通用页签新增日志设置：
  - 日志位置：默认 `<安装目录>/logs`，可自定义目录、可恢复默认；目录可写性在保存前校验。
  - 记录级别：`debug` / `info` / `warn` / `error`，默认 `info`，表示记录该级别及更高级别。
  - 日志文件名固定为本地日期 `YYYY-MM-DD.log`，例如 `2026-12-29.log`；跨天自动切换新文件，旧文件不删除。
- 主进程日志、任务生命周期日志与 WhisperX CLI 输出统一写入每日文件；写入失败不影响应用和转写运行。
- 不新增 npm 运行时依赖、不新增 Python 依赖、不改 WhisperX 源码、renderer 仍无文件系统权限。

## 非目标

- 以实时文本代替最终 TXT 文件：成功后的最终显示一律以磁盘上的 TXT 文件为准，文件缺失时显示错误而不是假装实时文本就是最终结果。
- 解析框内编辑、导出、复制按钮，或跨应用重启保留上次文本。
- 日志自动清理、按大小轮转、压缩或归档策略。
- 记录级别联动 WhisperX CLI 的 `--log-level`。
- 把界面日志区改成从文件回读，或增加历史任务/历史日志查看器。
- 监控采样数据、进度百分比行、renderer 控制台输出写入日志文件。
- 改变运行日志中 `Transcript:` 行的现有显示/记录行为（实时解析是旁路提取，原始行仍按现有方式进入界面日志与文件日志）。

## 约束与现状

- 设置文件位于 `userData/settings.json`（`electron/main/controller.js:184-187`），当前 `SettingsStore` 只存 `{ pythonPath, monitorEnabled }`（`electron/main/settings.js:6-55`，版本保持 1）。
- 现有设置测试对完整对象做 `deepEqual`（`electron/test/settings.test.js:24-31`，`electron/test/controller.test.js:871-879,895-905`），新增字段必须同步更新断言。
- 主进程常量 `PROJECT_ROOT = path.resolve(__dirname, '..', '..')`（`electron/main/main.js:22`），即当前开发/免安装运行时的仓库根目录（`start.bat` 所在目录）。打包运行时“安装目录”应为可执行文件所在目录（`path.dirname(app.getPath('exe'))`）；**不能**用 `process.cwd()`，因为 `start.bat` 以 `electron/` 为工作目录启动（`start.bat:49`）。
- 主进程日志统一入口是 `AppController._appendLog(stream, text)`（`controller.js:857-876`）：`stdout`/`stderr` 来自 WhisperX 子进程，`system` 为主进程生成的中文状态行。进度行在 `_handleRunLine` 中提前返回（`controller.js:1100-1128`），不会进入日志区；文件日志沿用同一口径。
- WhisperX CLI 的 `--verbose` 默认 `True`（`whisperx/__main__.py:27`），因此当前调用下标准输出会包含每段的 `Transcript: [起 --> 止] 文本` 行（`whisperx/asr.py:404-405`）和 `Progress: ...` 行（`asr.py:389-393`）。这些行经过 `_handleRunLine` 后会出现在界面日志中（Progress 行除外），但并不等同于最终 TXT 文件（最终 TXT 在说话人分离后写入，带 `[spk]: ` 前缀）。实时解析依赖 `Transcript:` 行，因此实施时在 `buildCliArgs` 中显式传入 `--verbose True`（`str2bool` 只接受首字母大写的 `True`，见 `whisperx/utils.py:173-178`），不再依赖 CLI 默认值；`--log-level info` 保持不变。
- TXT 文件在转写、对齐、说话人分离之后统一写出（`transcribe.py:239-242`），因此成功前不存在可信的最终文本文件。
- 根目录 `.gitignore:59` 与 `electron/.gitignore:4` 已忽略 `*.log`，日志文件不会进入版本库。
- 测试命令为 `cd electron && npm test`（`electron/package.json:10`，使用 `node --test`）和 `npm run test:e2e`。
- 当前运行环境下默认日志目录为 `G:\AiSpace\whisperX\logs`（若打包发布则为 `<安装目录>\logs`）。若应用安装在无写权限目录（如 Windows `Program Files`），写入会失败，需要界面提示并允许用户改选目录。

## 方案比较

### 1. 解析输出文本来源

- **O1 任务成功后读取最终 TXT 文件**：主进程在 `_finalizeRun` 判定成功（退出码 0）后，从本次输出目录读取 `<音频文件名>.txt`，有上限地读入内存，再随状态快照给 renderer。好处：内容来自磁盘上的最终结果文件（仅去 BOM、统一换行），包含对齐/说话人分离后的最终内容；失败/停止时不会显示半截文本。代价：只能在任务结束后出现，转写过程中不逐行刷新。**经确认不单独采用**（需要边转边看）。
- **O2 运行中解析 `Transcript:` 行实时显示**：在主进程中匹配 `Transcript: [...] 文本`，边跑边显示。好处：即时可见。代价：文本是强制对齐与说话人分离之前的原始 ASR 段落，可能与最终 TXT 不一致（分离后带说话人前缀）；依赖 CLI 打印格式（`asr.py:404-405` 仅在 `verbose` 时打印，且属于日志文本而非稳定协议）。**经确认不单独采用**（不能作为最终结果）。
- **O3 混合方案（采用，用户已确认“边转边看”）**：运行中解析 `Transcript:` 行并持续显示；任务成功后读取最终 TXT 文件并整体替换。好处：过程可见，最终结果与磁盘文件一致，包含对齐/说话人分离后的最终内容；失败/停止时保留已解析的部分文本并明确标注“未完成”。代价：多一套行解析与状态更新；界面日志里同样的 `Transcript:` 行仍会保留（不改变现有日志行为）；实时文本依赖 `--verbose True`，实施时显式传入。

### 2. 解析输出框位置

- **P1 放在右侧运行卡片内、结果横幅下方、运行日志上方（采用）**：宽屏（≥1280px）时右栏本身就是运行卡片（`styles.css:2172-2203`），解析输出与运行日志纵向排列，宽度足够，自动换行效果好；窄屏单列时也遵循同一顺序。只在输出格式为 `txt` 时插入该区块，隐藏时日志区恢复原样。
- **P2 在工作区新增第三列**：在 1280px 宽度下三列每列仅约 350px，配置、日志、解析文本都会过窄，放弃。
- **P3 与运行日志做成页签**：要么看不到日志，要么看不到解析文本，增加切换操作，不符合“增加一个输出框”的要求，放弃。

### 3. 文件日志实现

- **L1 主进程自建 `FileLogger`（采用）**：新增 `electron/main/logger.js`，只使用 Node 内置 `fs`/`path`。统一接收应用事件、控制器事件与 CLI 输出，按本地日期计算文件名，写入时检查跨天并切换文件，按级别过滤。无新依赖，可注入时钟与文件系统，便于单元测试。
- **L2 复用 WhisperX Python 日志写文件**：`log_utils.setup_logging` 虽然支持 `log_file`，但 CLI 没有 `--log_file` 参数，必须修改 WhisperX 源码（违背既有约束）；且只能记录 Python 日志，无法记录 Electron 主进程事件；`logging.FileHandler` 本身也不按天分文件。放弃。
- **L3 引入 `electron-log` 等第三方库**：主进程目前没有运行时依赖（`electron/package.json` 仅 `electron` 开发依赖）；按天分文件仍需自定义文件解析逻辑。为一个简单追加写文件引入依赖不划算，放弃。

### 4. 记录级别与 WhisperX CLI 的关系

- **K1 只过滤应用的文件日志（采用）**：WhisperX 仍固定 `--log-level info`，保证 `inferPhase` 与进度百分比依赖的 INFO 行稳定存在；`debug/info/warn/error` 只决定写进每日日志文件的内容。界面日志、进度条行为完全不变。
- **K2 把记录级别映射为 CLI `--log-level`**：选 `warn`/`error` 时 CLI 不再输出阶段 INFO 行，`inferPhase` 失效，转写/对齐百分比无法显示，甚至界面日志近乎为空。选 `debug` 时输出暴增。放弃。

## 功能与行为

### 1. 解析输出框

界面位置（右侧运行卡片，当前输出格式为 `txt` 或 `all` 时出现）：

```text
┌──────────────────────────────────────────────┐
│ 运行状态           [转写完成]      耗时 0:42  │
│ ──────────────────────────────────────────── │
│ ✓ 转写完成                                    │
│   结果文件：demo audio.txt                   │
│   输出目录：G:\...\audio          [打开输出目录] │
│                                              │
│ 解析输出                     demo audio.txt   │
│ ┌──────────────────────────────────────────┐ │
│ │ 第一段文本，很长很长时自动换行，不会出现   │ │
│ │ 横向滚动条。                             │ │
│ │ 第二段文本……                             │ │
│ └──────────────────────────────────────────┘ │
│                                              │
│ 运行日志                               12 行  │
│ ┌──────────────────────────────────────────┐ │
│ │ · Performing transcription...           │ │
│ └──────────────────────────────────────────┘ │
└──────────────────────────────────────────────┘
```

- **显示条件（已确认）**：当前输出格式为 `txt` 或 `all` 时显示（两者都会生成 `.txt`）；`srt`、`vtt`、`tsv`、`json`、`aud` 时完全隐藏。判定使用 `['txt', 'all'].includes(els.optFormat.value)`。格式下拉框在任务运行中禁用（`renderSelects` 的 `locked`），任务结束后切换格式会立即显示/隐藏解析框。
- **数据来源：运行中实时解析（边转边看）**：
  - `buildCliArgs` 显式传入 `--verbose True`（与现有 `--log-level info` 并存，`electron/main/cli.js:114-131`），保证 WhisperX 在转写阶段输出 `Transcript: [起 --> 止] 文本` 行（`whisperx/asr.py:404-405`）。
  - `cli.js` 新增 `parseTranscriptLine(line)`：先 `stripLogPrefix(line)`，再去首尾空白，匹配 `/^Transcript:\s*\[[\d.]+\s*-->\s*[\d.]+\]\s?(.*)$/`，返回去掉时间戳前缀的段落文本（首尾 `trim()`，与 `WriteTXT` 的 `segment["text"].strip()` 口径一致）；不匹配返回 `null`；文本为空的行忽略。
  - `controller._handleRunLine` 在现有阶段推断与 `Progress:` 行处理之后、调用 `_appendLog` 之前解析该行；仅当本次运行输出格式为 `txt` 或 `all` 时，把段落文本追加到实时文本（段落之间以 `\n` 连接），更新 `task.outputText`（`source: 'live'`、`complete: false`、`lineCount` 递增）并 `_emitState()` 通知界面。
  - 该 `Transcript:` 行**仍然**按现状写入界面日志与文件日志（级别 `info`），不改变日志内容，也不影响 `_handleRunLine` 的日志行截断等机制。
  - 实时文本更新频率与现有进度行广播一致（WhisperX 每产生一个 VAD 段先打印 `Progress:` 后打印 `Transcript:`），不额外增加定时器。
  - 运行中显示时文本只追加，不修改已显示的段落；`textContent` 更新时保持滚动位置逻辑与日志区一致（用户位于底部时自动跟随，向上翻看时不强制拉到底部）。
- **数据来源：任务成功后的最终校准**：
  - `_finalizeRun` 在退出码为 0 的成功分支里，若本次运行输出格式为 `txt` 或 `all`，读取 `<outputDir>/<path.parse(audioPath).name>.txt`，成功则用文件内容整体替换实时文本（`source: 'file'`、`complete: true`）。
  - 读取上限 `LIMITS.outputTextMaxBytes = 2 * 1024 * 1024`（2 MiB）：先 `stat` 获取原文件大小（`sizeBytes`），超过上限时只读取前 2 MiB 并标记 `truncated: true`，不把超大文件整体读入；截断时按 UTF-8 字节边界回退（最多 3 字节），不把多字节字符切成半个。
  - 文本以 UTF-8 读取；去掉 UTF-8 BOM，`\r\n`（Windows 上 WhisperX 写出的行尾）统一为 `\n` 以便在 `pre-wrap` 下显示。除 BOM 与行尾规范化外不改写原文；未截断时显示文本与磁盘 TXT 的逻辑文本一致（含说话人分离后的 `[speaker]: ` 前缀）。
  - 文件不存在、不是普通文件、读取失败时，返回可读的错误信息并丢弃实时文本（不把部分文本当作最终结果），在框内显示错误；不影响任务成功状态与结果横幅。
  - 空文件显示“（TXT 文件为空）”。
- **任务启动与结束时的清理规则**：
  - 任务启动时清空上一次的解析输出（包括实时文本与错误），避免显示旧文本。
  - 任务失败或已停止：保留本次运行中已解析的实时文本（若有），标记为部分文本，框内显示“任务未完成，以下为已解析的部分文本，可能与最终结果不一致。”；若没有解析到任何文本，显示“本次任务未生成解析文本。”。不读取 TXT 文件。
  - 成功但本次运行的输出格式不含 TXT（例如用户在任务结束后把格式切到 `txt`/`all` 查看上一次结果）：显示“上一次转写的输出格式为 SRT，未生成 TXT 文本。”。
  - 上次任务成功后再次切换格式，不会清除已读取的最终文本；只有开始新任务才会清空。
- **任务状态与显示内容**：
  - 未开始：占位提示“转写完成后，解析文本会自动显示在这里。”
  - 运行中 / 正在停止：有实时段落时显示文本，头部显示“解析中… · N 段”；还没有段落时显示“正在解析，文本会随转写进度显示…”。
  - 成功且读取成功：显示最终 TXT 文本；头部右侧显示文件名、行数；截断时显示“已截断，仅显示前 2 MB”的提示。
  - 成功但文件缺失/不可读：显示具体错误（如“未找到 TXT 输出文件：…”）与完整路径提示；不显示实时文本。
  - 失败 / 已停止：按上面“清理规则”显示部分文本提示或“本次任务未生成解析文本。”。
- **自动换行**：文本节点使用 `textContent` 写入；CSS 使用 `white-space: pre-wrap; overflow-wrap: anywhere; word-break: break-word;`，保留原文换行，仅视觉折行，不向文本中插入换行符，复制出来仍是原文的行结构。框体 `overflow-y: auto`，可键盘聚焦滚动（`tabindex="0"`）。
- **无障碍与安全**：`<section aria-labelledby="parsed-output-title">`，标题“解析输出”，滚动区 `role="region" aria-label="解析输出文本"`。renderer 不接触文件系统，文本只经主进程状态快照传递；主进程不把 renderer 传入的任何路径用于读取（路径由已选音频与输出目录构造，`path.parse(...).name` 已去除目录部分）。

### 2. 日志位置与记录级别

**默认位置与文件命名**

- 默认目录：`<安装目录>/logs`
  - 开发/免安装运行（`app.isPackaged === false`）：`PROJECT_ROOT/logs`，当前机器即 `G:\AiSpace\whisperX\logs`。
  - 打包运行（`app.isPackaged === true`）：`path.dirname(app.getPath('exe'))/logs`。
  - 由纯函数 `resolveDefaultLogDir({ isPackaged, executablePath, projectRoot })` 统一计算，便于测试。
- 文件名：本地时区日期 `YYYY-MM-DD.log`，例如 `2026-12-29.log`，位于日志目录下。
- 跨天切换：每次写入前计算当前本地日期；日期与当前打开文件不同时，关闭旧文件句柄并按新日期打开新文件。即使应用跨午夜运行、或转写任务跨午夜，也会自动落到新文件，不需要定时器。
- 文件以追加模式打开；同一天多次启动应用会继续追加到当天同一个文件。
- 不自动删除旧日志；只有当天有日志写入时才会创建当天文件。

**记录级别**

- 取值：`debug` < `info` < `warn` < `error`，默认 `info`。选择某一级别表示记录该级别及更高级别。
  - `debug`：最详细，含窗口/监控/应用内部细节。
  - `info`：应用生命周期、环境检查结果、任务启动/完成、CLI 标准输出。
  - `warn`：CLI 标准错误、停止任务、非致命异常。
  - `error`：启动失败、任务失败、IPC/渲染器/主进程异常。
- 界面日志区与进度条不受本设置影响；WhisperX CLI 仍固定传 `--log-level info`（`cli.js:125-126`）。

**写入日志文件的内容与级别映射**

| 来源 | `scope` | 级别 | 说明 |
|------|---------|------|------|
| 主进程启动、窗口创建、关闭确认、退出 | `app` | info | 含应用名与版本 |
| 窗口最小化/恢复/隐藏/显示，监控暂停/恢复 | `app` / `monitor` | debug | 频率可控 |
| IPC 处理异常、渲染器加载失败、会话权限配置失败、启动失败 | `ipc` / `app` | error | 替换现有 `console.error` 调用点，控制台输出保留 |
| 控制器未捕获异常（`reportError`） | `app` | error | 现在默认 `console.error`（`controller.js:181`） |
| 设置保存：Python 路径、监控开关、日志目录、日志级别 | `settings` | info | 只记录值，不记录环境变量 |
| 环境检查结果摘要、一键诊断调用与结果摘要 | `env` | info | 不含 HF_TOKEN 等任何凭据值 |
| 任务启动系统行（音频名、输出目录、模型、格式、执行命令） | `task` | info | 与界面日志一致的现有 `system` 行 |
| 任务阶段变化（loading/transcribing/aligning/diarizing） | `task` | debug | 不改变界面行为 |
| 任务完成（退出码 0、生成文件列表） | `task` | info | |
| 任务失败、启动失败 | `task` | error | 含退出码/信号/错误摘要 |
| 请求停止、任务已停止、停止超时 | `task` | warn | |
| WhisperX CLI 标准输出行（含 `Transcript:` 行） | `cli` | info | 原样保留原始行文本 |
| WhisperX CLI 标准错误行 | `cli` | warn | 原样保留原始行文本 |
| `Progress: X%` 行 | — | 不写入 | 与界面日志一致，避免刷爆文件（`controller.js:1100-1128`） |

- 行格式：`YYYY-MM-DD HH:mm:ss.SSS [LEVEL] [scope] message`，例如：
  `2026-12-29 14:03:11.482 [INFO] [task] 开始转写：demo audio.wav → G:\AiSpace\whisperX\audio（模型 small，格式 txt）`
- 多行消息（如异常堆栈）续行按原样换行写入，不以续行冒充新级别记录。
- 控制台 `console.error` 的现有行为保留，同时写入日志文件。
- 写入失败（目录无权限、磁盘满、路径失效）时：
  - 绝不抛出异常、不中断转写、不影响界面日志与状态。
  - 同一错误只向控制台输出一次；最近一次错误通过 `onStatusChange` 写入 `loggingError`，在设置页日志设置下方显示红色错误提示。
  - 后续写入继续尝试；修复权限或改选目录后自动恢复并清除错误。

**设置界面（设置 → 通用）**

- 在“显示监控浮框”开关下方新增“日志记录”区块（不放在“环境配置”页，因为环境配置页在任务运行中会禁用变更）：
  - 日志位置：显示当前生效目录（等宽字体，超长可省略并 `title` 显示完整路径），带“默认/自定义”徽标；按钮“更改…”（原生目录选择对话框）与“恢复默认”（当前为默认时隐藏，复用输出目录行的交互模式，见 `index.html:102-114`、`app.js:620-647`）。
  - 今日日志文件：显示当前日期对应的文件完整路径，例如 `<日志目录>\2026-12-29.log`，说明“每天按年月日新建文件，旧文件不会自动删除”。
  - 记录级别：下拉框，选项为调试（debug，最详细）、信息（info，默认）、警告（warn）、错误（error，仅错误）；下方提示“记录所选级别及更高级别；不改变 WhisperX 运行输出与界面日志”。
  - 错误行：`#log-settings-error` 显示目录校验/保存失败；`loggingError` 非空时显示“日志文件写入失败：…”。
- 交互与现有设置保持一致：修改即时生效并持久化；任务运行期间允许修改日志设置（与转写无冲突）；失败时回滚界面显示并 toast 错误。

**校验与保存流程**

- 选择目录：
  1. `dialog.showOpenDialog({ title: '选择日志目录', properties: ['openDirectory', 'createDirectory'], defaultPath: 当前日志目录 })`；取消返回 `{ ok: true, canceled: true, state }`。
  2. 对所选目录先 `mkdirSync(dir, { recursive: true })`，再复用 `checkWritableDirectory(dir, fs)`（`controller.js:83-122`，真实创建并删除探针文件，适配 Windows）。
  3. 校验失败返回 `{ ok: false, code: 'LOG_DIR_UNWRITABLE', error: '所选日志目录不可用（原因）：路径' }`，不保存设置。
  4. 校验通过后保存设置、即时重配 logger（切换新目录，新写入进入新文件）。
- 恢复默认：保存 `logDir: null`，使用默认目录，并即时重配。
- 修改级别：校验必须是四个合法值之一；非法值返回 `{ ok: false, code: 'INVALID_REQUEST', error: '日志级别无效。' }`；合法则保存并即时生效，后续日志立即按新级别过滤。
- 所有保存失败沿用现有 `SETTINGS_WRITE_FAILED` 错误格式（`controller.js:655-660`）。

## 数据与接口

**设置文件 `userData/settings.json`（版本保持 1，向后兼容）**

```json
{
  "version": 1,
  "pythonPath": null,
  "monitorEnabled": true,
  "logDir": null,
  "logLevel": "info"
}
```

- `logDir`：`null` 表示使用默认目录；自定义时为绝对路径（`path.normalize`）。加载和保存时非绝对路径、空串、非字符串一律归一化为 `null`。
- `logLevel`：`'debug' | 'info' | 'warn' | 'error'`，缺失或非法归一化为 `'info'`。
- 旧版本设置文件（无这两个字段）加载后自动得到默认值。

**状态快照 `settings` 字段新增**

```js
{
  // 现有字段：pythonPath, source, isCustom, found, monitorEnabled
  logDir: 'G:\\AiSpace\\whisperX\\logs', // 当前生效目录（始终为绝对路径）
  logDirIsDefault: true,
  logLevel: 'info',
  logFileToday: 'G:\\AiSpace\\whisperX\\logs\\2026-12-29.log',
  loggingError: null // 或最近一次日志写入失败的错误文本
}
```

**任务状态 `task.outputText` 字段新增（随 `ui:state` 与 `app:get-state` 返回）**

```js
// 任务运行中：实时解析到的段落（尚未完成）
{
  available: true,
  source: 'live',     // 'live' | 'file'
  complete: false,   // 成功并读取最终 TXT 后才为 true
  path: 'G:\\AiSpace\\whisperX\\audio\\demo audio.txt', // 预期最终 TXT 路径
  text: '第一段\n第二段',
  lineCount: 2,      // 当前已解析的段落/行数
  sizeBytes: null,   // 实时阶段未知
  truncated: false,
  error: null
}
// 任务成功且读取最终 TXT 后：
{
  available: true,
  source: 'file',
  complete: true,
  path: 'G:\\AiSpace\\whisperX\\audio\\demo audio.txt',
  text: '第一段\n第二段', // 去 BOM、换行统一为 \n 后的最终文本
  lineCount: 2,
  sizeBytes: 1234,    // 原 TXT 文件字节数（stat）
  truncated: false,   // true 表示原文件超过 2 MiB，text 仅为开头部分
  error: null
}
// 成功但读取失败/文件缺失时（实时文本已丢弃）：
{
  available: false,
  source: 'file',
  complete: true,
  path: 'G:\\AiSpace\\whisperX\\audio\\demo audio.txt',
  text: '',
  lineCount: 0,
  sizeBytes: null,
  truncated: false,
  error: '未找到 TXT 输出文件：…'
}
// 未开始，或本次运行没有解析到任何文本：null
```

- 任务启动时重置为 `null`；运行中按 `parseTranscriptLine` 结果累加；失败/停止时若已有实时文本则保留（`source: 'live'`、`complete: false`），否则为 `null`；成功时替换为 `source: 'file'` 的最终结果或错误对象。
- `lineCount` 在实时阶段为已解析段落数，最终阶段为规范化后 `text` 的行数（以 `\n` 分隔，空文本为 0）。

**新增模块 `electron/main/logger.js`**

- `LOG_LEVELS = ['debug', 'info', 'warn', 'error']`、`DEFAULT_LOG_LEVEL = 'info'`。
- `normalizeLogLevel(value)`：非法或缺失返回 `'info'`。
- `formatLogDate(date)` → 本地 `YYYY-MM-DD`；`resolveLogFilePath(dir, date)` → `path.join(dir, `${formatLogDate(date)}.log`)`。
- `resolveDefaultLogDir({ isPackaged, executablePath, projectRoot })` → `path.join(isPackaged ? path.dirname(executablePath) : projectRoot, 'logs')`。
- `class AppLogger`：
  - `constructor({ dir, level, now, fsImpl, onStatusChange })`；可注入 `now`、`fsImpl` 与状态回调用于测试。
  - `configure({ dir, level })`：即时更新目录与级别；目录变化时关闭旧句柄并重置。
  - `debug(scope, message)` / `info` / `warn` / `error`：低于阈值的直接丢弃；写入前按 `now()` 检查日期并切换每日文件。
  - `getStatus()`：返回 `{ dir, level, filePath, error }`。
  - `close()`：关闭文件句柄（应用退出时调用）。
  - 写入采用按行追加到当前每日文件；失败不抛出，记录 `error` 并回退到控制台提示。
  - 失败恢复通知：每次写失败后设置 `error`，仅当错误文本发生变化（`null → 文本`、`文本 → 另一文本`、`文本 → null`）时调用一次 `onStatusChange({ error })`，避免连续失败时刷屏。控制器传入的回调更新 `settings` 快照中的 `loggingError` 并抛出一次 `_emitState()`；下一次日志写入仍会重试，成功后错误清空并再次通知，设置页据此显示/清除错误。

**IPC 与 preload 新增**

- `app:choose-log-dir` → `controller.chooseLogDir()`
- `app:reset-log-dir` → `controller.resetLogDir()`
- `app:set-log-level` → `controller.setLogLevel(level)`
- `preload.js` 白名单新增：`chooseLogDir()`、`resetLogDir()`、`setLogLevel(level)`。
- 解析输出不需要新 IPC（文本随状态快照传递）。

**主进程接线**

- `main.js` 的 `onReady` 先按当前运行方式计算 `defaultLogDir`，创建 `AppLogger`，再传给 `new AppController({ ..., logger, defaultLogDir })`；`AppLogger` 由控制器在构造时按已加载设置完成首次 `configure`。
- 所有现有 `console.error` 调用点（`main.js:76,178,252,271,311,317`、`controller.js:181`）同时写入对应级别的文件日志。
- 应用退出（`before-quit`）写入退出日志并 `logger.close()`。
- 测试注入临时 `defaultLogDir` 或假 logger，避免在仓库 `logs/` 下产生测试文件。

**常量（`electron/main/catalog.js`）**

- `LIMITS.outputTextMaxBytes = 2 * 1024 * 1024`
- `LOG_LEVELS` 选项与中文标签可放在 `catalog.js`（供设置下拉框与校验共用），或以静态 `<option>` 放在 `index.html`；实现时保持单一来源。

**renderer 改动点**

- `renderer/index.html`：运行卡片内新增解析输出区块（`#parsed-output-section`、`#parsed-output-title`、`#parsed-output-meta`、`#parsed-output-view`、`#parsed-output-empty`、`#parsed-output-text`）；设置通用页新增日志设置区块（`#settings-log-dir`、`#settings-log-dir-badge`、`#btn-choose-log-dir`、`#btn-reset-log-dir`、`#opt-log-level`、`#log-settings-error`、`#log-write-error`）。
- `renderer/app.js`：
  - `els` 增加上述元素；`runtime.local` 增加 `logBusy`。
  - `renderRun` 调用 `renderParsedOutput(snapshot, task, active)`：可见性由 `['txt', 'all'].includes(els.optFormat.value)` 决定；内容更新仅在任务状态/文本变化时写入 DOM，避免无谓重绘；实时文本更新时按与日志区一致的滚动规则保持底部跟随。
  - `renderSettings` 回填日志设置；修改时调用新 API；失败时调用 `setSettingsError` 并重新渲染。
  - `bindEvents` 绑定更改/恢复目录与级别下拉框；`opt-format` 已有的 `change → render()`（`app.js:1613`）使解析框即时显隐。
- `renderer/styles.css`：新增解析输出框样式（沿用现有 `--surface` / `--border` / `--text` / `--muted` 变量与 `pre-wrap` 自动换行），宽屏（≥1280px）下高度建议 `clamp(180px, 30vh, 420px)`，窄屏 `clamp(140px, 24vh, 300px)`。

## 安全与隐私

- 解析文本只读取本次任务输出目录下由音频基名派生的 `.txt` 文件；renderer 不能指定任意路径。
- 文本通过 `textContent` 渲染，不解析 HTML/Markdown 标签，避免注入。
- 读取有 2 MiB 上限，避免超大文件导致主进程/渲染进程内存问题。
- 日志文件写在本机文件系统，不上传；不记录环境变量、HF_TOKEN、凭据或完整进程环境。
- 日志路径变更必须经主进程原生对话框选择并做真实可写探针，renderer 只能提交设置意图，不能任意写文件。
- 新增 IPC 全部沿用 `isTrustedEvent` 校验与 preload 白名单，不放松 CSP、contextIsolation、sandbox。

## 测试与验收

测试沿用 `node --test`（`cd electron && npm test`），端到端沿用 `npm run test:e2e`：

- 新增 `electron/test/logger.test.js`（使用临时目录与注入时钟）：
  - 文件名为本地日期 `YYYY-MM-DD.log`；同一天多次写入追加到同一文件；
  - 时钟跨天后下一次写入自动进入新日期文件，旧文件保持不变；
  - 级别阈值：`debug`/`info`/`warn`/`error` 的过滤结果；
  - `normalizeLogLevel` 非法值回退 `info`；`resolveDefaultLogDir` 在开发/打包两种输入下的结果；
  - 不可写目录（或注入的失败 fs）下不抛异常，`getStatus().error` 非空且后续可恢复。
- `electron/test/settings.test.js`：默认值包含 `logDir: null`、`logLevel: 'info'`；保存/加载往返；旧设置文件缺字段自动补默认；非法路径/级别归一化（更新现有 `deepEqual` 断言）。
- `electron/test/cli.test.js`：
  - `buildCliArgs` 参数包含 `--verbose True`（且 `--log-level` 仍为 `info`）；
  - `parseTranscriptLine` 对原始行 `Transcript: [0.0 --> 5.5] 你好`、带日志前缀行、文本含空格/方括号、无 `-->`、非 Transcript 行返回正确结果。
- `electron/test/controller.test.js`：
  - 运行中收到 `Transcript:` 行时，`task.outputText` 实时累加（`source: 'live'`、`complete: false`、`lineCount` 递增），且 `Transcript:` 行仍进入界面日志；仅 `txt`/`all` 格式累加，其他格式不累加；
  - 成功后 `task.outputText` 被最终 TXT 内容整体替换（`source: 'file'`、`complete: true`，含路径、行数、`sizeBytes`、截断标记）；
  - 成功但 TXT 缺失/不可读时 `available: false` 且丢弃实时文本；空文件显示空文本；超上限时按 UTF-8 边界截断；
  - 失败与停止时保留已解析的实时部分文本（无则 `null`）；新任务启动清空上一次文本；
  - `setLogLevel` 合法值持久化并即时生效、非法值返回 `INVALID_REQUEST`；`chooseLogDir` 校验可写（不可写返回 `LOG_DIR_UNWRITABLE` 且不保存）；`resetLogDir` 恢复默认；取消对话框不改变设置；
  - 任务日志、系统行、stderr、Progress 行与注入 logger 的级别映射符合上表（Progress 行不写入）；
  - 日志设置修改在任务运行中允许。
- `electron/test/e2e-smoke.js`：
  - 选择 TXT 时解析输出区块显示，任务运行中（假 CLI 写出 `Transcript:` 行后）实时显示段落文本，任务成功后替换为 `demo audio.txt` 内容；
  - 选择 `all` 时同样显示解析输出区块；切换到 `srt` 等非 TXT 格式时区块隐藏；
  - 设置 → 通用显示日志目录/级别控件的当前值；日志文件在临时日志目录下生成且包含任务开始与完成记录。
- 现有与设置文件结构相关的断言（`electron/test/settings.test.js:27`、`electron/test/controller.test.js:875,899` 等）随新增字段更新。

验收标准：

- 输出格式选择 `txt` 或 `all` 时，右侧运行卡片显示“解析输出”框；选择 `srt`/`vtt`/`tsv`/`json`/`aud` 时框隐藏。
- 任务运行中，每收到一段 `Transcript:` 输出，解析框内自动追加该段文本；长行自动换行、可滚动、可复制、用户位于底部时自动跟随新文本。
- 成功的 TXT 任务完成后，框内自动显示 `<音频名>.txt` 的最终文本（去掉 UTF-8 BOM、换行统一为 `\n`；未截断时内容与文件一致），替换运行中的实时文本；文件缺失、空文件、超 2 MiB 截断、失败/停止均有明确提示，且不会残留上一次任务的文本。
- 任务失败或停止时，若运行中已解析到文本，保留部分文本并明确标注“未完成，可能与最终结果不一致”；否则显示“本次任务未生成解析文本。”。
- 设置 → 通用可看到并修改日志位置与记录级别；默认位置为 `<安装目录>/logs`，当天文件名为 `YYYY-MM-DD.log`；修改后立即生效并持久化，重启后保持。
- 运行一次任务后，日志文件包含启动配置与任务/CLI 输出记录；跨天后新记录写入新日期文件；选择 `error` 级别后只记录错误及系统错误，原有界面日志与进度显示不受影响。
- 日志目录不可写或写入失败时，任务仍可正常完成，设置页显示可读错误并允许改选；恢复默认可用。
- 日志目录默认值在开发运行与打包运行两种路径解析下都落在“安装目录/logs”，不依赖 `process.cwd()`。
- 不新增依赖，不修改 WhisperX 源码；renderer 无文件系统/子进程能力；`npm test` 与 `npm run test:e2e` 全部通过。

## 取舍确认

1. **解析输出时机（已确认）**：采用 O3 混合方案“边转边看”——运行中解析 `Transcript:` 行实时显示，任务成功后用最终 TXT 文件整体替换校准。
2. **`all` 输出格式（已确认）**：`all` 与 `txt` 一样显示解析输出框；`srt`/`vtt`/`tsv`/`json`/`aud` 隐藏。
3. **日志文件记录范围（待确认）**：默认把应用主进程事件、任务系统行与 WhisperX 标准输出/标准错误都写入每日文件，记录级别只过滤文件日志、不改 WhisperX 的 `--log-level`（固定 `info`）。如果你只需要 WhisperX 运行输出、不希望应用事件进文件，也可按来源收窄。

## 留给实现者的决定

- 解析输出框与日志设置区块的具体视觉细节（字号、圆角、间距、高度定值、是否加“复制”按钮；复制按钮不是需求，可省略）。
- `AppLogger` 内部写入方式（保持打开的文件句柄同步追加，或按 tick 批量追加），前提是满足顺序性、每日切换、级别过滤、失败不抛出、关闭时释放句柄。
- `debug` 级别具体包含哪些细粒度事件（上表已列出最小集合，可补充但不得记录凭据）。
- `LOG_LEVELS` 选项文案与放置位置（`catalog.js` 或 `index.html` 静态选项），以及日志行时间戳是否含毫秒以外的额外字段。
- 超长 TXT 截断时界面提示的最终文案；空 TXT 文件的占位文案；实时文本头部“解析中… · N 段”的最终文案。
- `onStatusChange` 在控制器中的具体接线与防抖/合并方式（满足“状态变化才广播、不递归写日志”即可）。
- `controller.test.js` 中注入假 logger 的形式（与现有 `reportError`、`broadcast` 注入风格一致即可）。
