<h1 align="center">WhisperX（中文文档）</h1>

## Recall.ai - 会议转录 API

如果你正在寻找会议场景的转录 API，可以看看 [Recall.ai 的会议转录 API](https://www.recall.ai/product/meeting-transcription-api?utm_source=github&utm_medium=sponsorship&utm_campaign=mbain-whisperx)，它支持 Zoom、Google Meet、Microsoft Teams 等平台。Recall.ai 通过获取会议平台中的发言人数据和独立音频流来完成说话人分离，因此可以获得带真实发言人姓名的 100% 准确说话人分离。

<p align="center">
  <a href="https://github.com/m-bain/whisperX/stargazers">
    <img src="https://img.shields.io/github/stars/m-bain/whisperX.svg?colorA=orange&colorB=orange&logo=github"
         alt="GitHub stars">
  </a>
  <a href="https://github.com/m-bain/whisperX/issues">
        <img src="https://img.shields.io/github/issues/m-bain/whisperx.svg"
             alt="GitHub issues">
  </a>
  <a href="https://github.com/m-bain/whisperX/blob/master/LICENSE">
        <img src="https://img.shields.io/github/license/m-bain/whisperX.svg"
             alt="GitHub license">
  </a>
  <a href="https://arxiv.org/abs/2303.00747">
        <img src="http://img.shields.io/badge/Arxiv-2303.00747-B31B1B.svg"
             alt="ArXiv paper">
  </a>
  <a href="https://twitter.com/intent/tweet?text=&url=https%3A%2F%2Fgithub.com%2Fm-bain%2FwhisperX">
  <img src="https://img.shields.io/twitter/url/https/github.com/m-bain/whisperX.svg?style=social" alt="Twitter">
  </a>
</p>

<img width="1216" align="center" alt="whisperx-arch" src="https://raw.githubusercontent.com/m-bain/whisperX/refs/heads/main/figures/pipeline.png">

<!-- <p align="left">基于 Whisper 的自动语音识别（ASR），通过强制音素对齐和基于语音活动检测（VAD）的批处理，实现更高的时间戳精度与质量，以及更快的推理速度。</p> -->

<!-- <h2 align="left", id="what-is-it">What is it 🔎</h2> -->

本仓库提供快速的自动语音识别（使用 large-v2 模型可达 70 倍实时速度），支持词级时间戳和说话人分离。

- ⚡️ 批量推理，使用 whisper large-v2 实现 70 倍实时转录
- 🪶 [faster-whisper](https://github.com/guillaumekln/faster-whisper) 后端，large-v2 在 beam_size=5 下 GPU 显存占用小于 8GB
- 🎯 基于 wav2vec2 对齐的精准词级时间戳
- 👯‍♂️ 使用 [pyannote-audio](https://github.com/pyannote/pyannote-audio) 的说话人分离实现多说话人 ASR（说话人 ID 标签）
- 🗣️ VAD 预处理，减少幻觉，并且在批处理时不会造成 WER（词错误率）退化

**Whisper** 是由 [OpenAI 开发](https://github.com/openai/whisper)的 ASR 模型，在多样化音频的大型数据集上训练。虽然它能生成高度准确的转录，但其时间戳是语句级（utterance-level）而非词级的，且可能存在数秒的偏差。OpenAI 的 whisper 原生不支持批处理。

**基于音素的 ASR**：一组经过微调、用于识别区分单词的最小语音单元的模型，例如 "tap" 中的音素 p。一个常见的示例模型是 [wav2vec2.0](https://huggingface.co/facebook/wav2vec2-large-960h-lv60-self)。

**强制对齐（Forced Alignment）**：指将正字法文本转录与音频记录对齐，从而自动生成音素级切分的过程。

**语音活动检测（VAD）**：用于检测人类语音存在与否的技术。

**说话人分离（Speaker Diarization）**：根据每个说话人的身份，将包含人类语音的音频流划分为同质片段的过程。

<h2 align="left" id="highlights">最新动态🚨</h2>

- 在 [Ego4d 转录挑战赛](https://eval.ai/web/challenges/challenge-page/1637/leaderboard/3931/WER)中夺得第一名 🏆
- _WhisperX_ 被 INTERSPEECH 2023 接收
- v3 版本发布，70 倍加速已开源。使用基于 [faster-whisper](https://github.com/guillaumekln/faster-whisper) 后端的批量 whisper！
- 上下文感知批处理于 2026 年发布：我们成功在批量转录框架中启用了 condition_on_previous_context，改善了标点符号与专有名词的一致性。详见我们的 [ArXiv 预印本](https://arxiv.org/abs/2608.31170)。

<h2 align="left" id="setup">安装 ⚙️</h2>

### 0. CUDA 安装

如需使用 GPU 加速运行 WhisperX，请先安装 CUDA toolkit 12.8，再安装 WhisperX。仅使用 CPU 的话可跳过此步骤。

- **Linux** 用户请按照以下指南安装 CUDA toolkit 12.8：
  [Linux CUDA 安装指南](https://docs.nvidia.com/cuda/cuda-installation-guide-linux/)。
- **Windows** 用户请下载并安装 CUDA toolkit 12.8：
  [CUDA 下载页面](https://developer.nvidia.com/cuda-12-8-1-download-archive)。

### 1. 简单安装（推荐）

安装 WhisperX 最简单的方式是通过 PyPi：

```bash
pip install whisperx
```

或者使用 [uvx](https://docs.astral.sh/uv/guides/tools/#running-tools)：

```bash
uvx whisperx
```

### 2. 高级安装方式

以下安装方法面向开发者或有特定需求的用户。如果不确定，请使用上面的简单安装。

#### 方式 A：从 GitHub 安装

直接从 GitHub 仓库安装：

```bash
uvx git+https://github.com/m-bain/whisperX.git
```

#### 方式 B：开发者安装

如果你想修改代码或为项目做贡献：

```bash
git clone https://github.com/m-bain/whisperX.git
cd whisperX
uv sync --all-extras --dev
```

> **注意**：开发版本可能包含实验性功能和 bug。生产环境请使用 PyPI 上的稳定版本。

你可能还需要安装 ffmpeg、rust 等，请参考 OpenAI 的说明：https://github.com/openai/whisper#setup。

### 加速强制对齐（可选）

WhisperX 使用动态规划进行音素对齐。对于长音频文件或 GPU 上的批处理流水线，你可以通过安装 Numba 将对齐速度提升最高 30×–100×：

```bash
pip install "whisperx[fast]"
# 或者: pip install numba
```

如果安装了 Numba，WhisperX 会自动使用 JIT 编译的对齐循环。如果未安装 Numba，它会无缝回退到原生 PyTorch 实现，无需任何配置。

### 说话人分离

如需**启用说话人分离**，请在 `--hf_token` 参数后传入你的 Hugging Face 访问令牌（只读权限，可从[这里](https://huggingface.co/settings/tokens)生成），并接受 [speaker-diarization-community-1](https://huggingface.co/pyannote/speaker-diarization-community-1) 模型的用户协议。

<h2 align="left" id="example">用法 💬（命令行）</h2>

### 英语

在示例音频片段上运行 whisper（使用默认参数，whisper small），添加 `--highlight_words True` 可在 .srt 文件中可视化单词时间。

    whisperx path/to/audio.wav

使用 _WhisperX_ 并对齐到 wav2vec2.0 large 的结果：

https://user-images.githubusercontent.com/36994049/208253969-7e35fe2a-7541-434a-ae91-8e919540555d.mp4

对比原生 whisper 开箱即用的效果，可以看出它的许多转录内容时间不同步：

https://user-images.githubusercontent.com/36994049/207743923-b4f0d537-29ae-4be2-b404-bb941db73652.mov

如需更高的时间戳精度（代价是更高的 GPU 显存占用），请使用更大的模型（更大的对齐模型并未发现有多大帮助，参见论文），例如：

    whisperx path/to/audio.wav --model large-v2 --align_model WAV2VEC2_ASR_LARGE_LV60K_960H --batch_size 4

为转录文本标注说话人 ID（如已知说话人数可设置，例如 `--min_speakers 2` `--max_speakers 2`）：

    whisperx path/to/audio.wav --model large-v2 --diarize --highlight_words True

在 CPU 上运行（而非 GPU），也适用于 Mac OS X：

    whisperx path/to/audio.wav --compute_type int8 --device cpu

如需基于前文上下文进行条件生成（可将上一段文本作为上下文传入，在长音频上获得更好的结果）：

    whisperx path/to/audio.wav --model large-v2 --interleaved_context

### 其他语言

音素 ASR 对齐模型是_针对特定语言_的，对于已测试的语言，这些模型会[自动从 torchaudio 流水线或 huggingface 中选取](https://github.com/m-bain/whisperX/blob/f2da2f858e99e4211fe4f64b5f2938b007827e17/whisperx/alignment.py#L24-L58)。
只需传入 `--language` 语言代码，并使用 whisper 的 `--model large`。

目前默认通过 torchaudio 流水线提供 `{en, fr, de, es, it}` 的模型，并通过 Hugging Face 支持许多其他语言。当前支持的语言列表请见 [alignment.py](https://github.com/m-bain/whisperX/blob/main/whisperx/alignment.py) 中的 `DEFAULT_ALIGN_MODELS_HF`。如果检测到的语言不在此列表中，你需要从 [huggingface 模型中心](https://huggingface.co/models)找一个基于音素的 ASR 模型，并在你的数据上进行测试。

#### 例如：德语

    whisperx --model large-v2 --language de path/to/audio.wav

https://user-images.githubusercontent.com/36994049/208298811-e36002ba-3698-4731-97d4-0aebd07e0eb3.mov

更多其他语言的示例请见[这里](EXAMPLES.md)。

## Python 用法 🐍

```python
import whisperx
import gc
from whisperx.diarize import DiarizationPipeline

device = "cuda"
audio_file = "audio.mp3"
batch_size = 16 # 显存不足时请减小
compute_type = "float16" # 显存不足时可改为 "int8"（可能会降低精度）

# 1. 使用原始 whisper 转录（批量）
model = whisperx.load_model("large-v2", device, compute_type=compute_type)

# 将模型保存到本地路径（可选）
# model_dir = "/path/"
# model = whisperx.load_model("large-v2", device, compute_type=compute_type, download_root=model_dir)

audio = whisperx.load_audio(audio_file)

result = model.transcribe(audio, batch_size=batch_size, interleaved_context=True)
print(result["segments"]) # 对齐之前

# 显存不足时删除模型释放资源
# import gc; import torch; gc.collect(); torch.cuda.empty_cache(); del model

# 2. 对齐 whisper 输出
model_a, metadata = whisperx.load_align_model(language_code=result["language"], device=device)
result = whisperx.align(result["segments"], model_a, metadata, audio, device, return_char_alignments=False)

print(result["segments"]) # 对齐之后

# 显存不足时删除模型释放资源
# import gc; import torch; gc.collect(); torch.cuda.empty_cache(); del model_a

# 3. 分配说话人标签
diarize_model = DiarizationPipeline(token=YOUR_HF_TOKEN, device=device)

# 如已知说话人数，可添加最小/最大说话人数
diarize_segments = diarize_model(audio)
# diarize_model(audio, min_speakers=min_speakers, max_speakers=max_speakers)

result = whisperx.assign_word_speakers(diarize_segments, result)
print(diarize_segments)
print(result["segments"]) # 此时 segments 已分配说话人 ID
```

## 更新日志 📝

### 2026-12-30

- 重设计 Electron 界面为“本地转写工作台”：统一 4px 间距与字号令牌、移除背景光晕并采用单层卡片、1280px 以上双栏布局、840px/560px 断点下四/二/一列配置网格、最小 44px 热区以及 `prefers-reduced-motion` 支持。
- 主窗口围绕音频选择、常用选项与折叠的高级选项、唯一主操作（开始转写/停止任务）、运行状态与结果横幅、解析输出和运行日志重新组织，长内容在各自容器内独立滚动。
- 改进无障碍体验：可见焦点环、状态颜色配合图标与文字、页签支持方向键及 Home/End 导航、Esc 关闭并恢复焦点、异步操作使用 `aria-busy`、错误使用 `role="alert"`。
- 修复加载状态，仅被触发的操作显示对应的加载文案与 Spinner；降低窗口最小宽度，使 840px 与 560px 布局可达。

### 2026-12-29

- 新增 Electron 本地转写桌面端（`electron/`）：通过原生文件对话框选择音频、配置常用转写选项，并以本地子进程方式调用现有 WhisperX CLI，音频不上传、不复制。
- 新增 Windows 启动与停止脚本 `start.bat`、`stop.bat`。
- 新增宽屏自适应双栏布局，以及显示 CPU、内存、GPU、显存占用的系统监控浮框。
- 基于 CLI 的 `--print_progress` 输出新增真实百分比进度条、已用时间与预估剩余时间。
- 新增按当前显卡显存或系统内存自动选择模型的功能，并在手动选择模型时显示显存占用估算。
- 将设置页改版为“通用 / 环境配置 / 关于”三页签，并新增一键环境诊断。
- 新增“解析输出”实时面板（输出格式包含 TXT 时显示，任务成功后以最终 TXT 文件校准）以及按天落盘的文件日志（可在设置中配置日志目录与记录级别）。
- 新增 `--fast_align` 命令行参数用于开关 Numba JIT 加速强制对齐（默认 `True`，`False` 强制使用原生 PyTorch 实现）。
- 过滤任务环境中的已知良性第三方警告，并将内置的 pyannote VAD 权重升级到 Lightning 2.5.5 格式。
- 新增简体中文 README（`README-zh.md`）、`docs/` 下的设计文档以及 `tests/test_fast_align_option.py`。

## 在线演示 🚀

[![Replicate (large-v3](https://img.shields.io/static/v1?label=Replicate+WhisperX+large-v3&message=Demo+%26+Cloud+API&color=blue)](https://replicate.com/victor-upmeet/whisperx)
[![Replicate (large-v2](https://img.shields.io/static/v1?label=Replicate+WhisperX+large-v2&message=Demo+%26+Cloud+API&color=blue)](https://replicate.com/daanelson/whisperx)
[![Replicate (medium)](https://img.shields.io/static/v1?label=Replicate+WhisperX+medium&message=Demo+%26+Cloud+API&color=blue)](https://replicate.com/carnifexer/whisperx)

如果你没有自己的 GPU，可以使用上面的链接在线试用 WhisperX。

<h2 align="left" id="whisper-mod">技术细节 👷‍♂️</h2>

关于批处理与对齐的具体细节、VAD 的效果，以及所选对齐模型的说明，请参阅预印本[论文](https://www.robots.ox.ac.uk/~vgg/publications/2023/Bain23/bain23.pdf)。

如需降低 GPU 显存占用，可尝试以下任意方法（2. 和 3. 可能影响质量）：

1.  减小批处理大小，例如 `--batch_size 4`
2.  使用更小的 ASR 模型 `--model base`
3.  使用更轻量的计算类型 `--compute_type int8`

与 openai 官方 whisper 的转录差异：

1. 转录时不使用时间戳。为了实现单次批处理，whisper 推理以 `--without_timestamps True` 运行，这确保批次中的每个样本只需一次前向传播。但这可能导致与默认 whisper 输出的差异。
2. 基于 VAD 的分段转录，不同于 openai 的缓冲式转录。在 WhisperX 论文中，我们展示了这种方式可以降低 WER，并实现精确的批量推理。
3. `--condition_on_prev_text` 默认设为 `False`（减少幻觉）。

<h2 align="left" id="limitations">局限性 ⚠️</h2>

- 转录文本中包含对齐模型词典中不存在字符的单词（例如 "2014." 或 "£13.60"）无法对齐，因此不会获得时间信息。
- Whisper 和 WhisperX 对重叠语音的处理都不太好
- 说话人分离远非完美
- 需要特定语言的 wav2vec2 模型

<h2 align="left" id="contribute">参与贡献 🧑‍🏫</h2>

如果你会说多种语言，为这个项目做贡献的一个主要方式就是在 huggingface 上查找音素模型（或训练你自己的模型），并在目标语言的语音上进行测试。如果结果不错，请提交 pull request 并附上一些展示其效果的示例。

我们也非常欢迎提交 bug 和 pull request，以让这个项目继续前进，因为它已经逐渐超出了最初的研究范围。

<h2 align="left" id="coming-soon">TODO 🗓</h2>

- [x] 多语言初始化

- [x] 基于语言检测自动选择对齐模型

- [x] Python 用法

- [x] 集成说话人分离

- [x] 模型清理（model flush），适用于 GPU 显存较小的场景

- [x] faster-whisper 后端

- [x] 添加 max-line 等参数（参见 openai 的 whisper utils.py）

- [x] 句子级分段（nltk toolbox）

- [x] 改进对齐逻辑

- [ ] 用说话人分离和单词高亮更新示例

- [ ] 字幕 .ass 输出 <- 计划恢复（v3 中被移除）

- [ ] 添加基准测试代码（使用 TEDLIUM 评测 spd/WER 与单词切分）

- [x] 支持 silero-vad 作为可选 VAD 方案

- [ ] 改进说话人分离（词级）。_比预想的更难……_

<h2 align="left" id="contact">联系/支持 📇</h2>

如有疑问，请联系 maxhbain@gmail.com。

<a href="https://www.buymeacoffee.com/maxhbain" target="_blank"><img src="https://cdn.buymeacoffee.com/buttons/default-orange.png" alt="Buy Me A Coffee" height="41" width="174"></a>

<h2 align="left" id="acks">致谢 🙏</h2>

这项工作以及我的博士研究，由 [VGG（Visual Geometry Group）](https://www.robots.ox.ac.uk/~vgg/)和牛津大学支持。

当然，这建立在 [openAI 的 whisper](https://github.com/openai/whisper) 之上。
对齐核心代码借鉴自 [PyTorch 强制对齐教程](https://pytorch.org/tutorials/intermediate/forced_alignment_with_torchaudio_tutorial.html)
并使用了出色的 pyannote VAD / 说话人分离 https://github.com/pyannote/pyannote-audio

VAD 与说话人分离模型来自：

- [pyannote-audio](https://github.com/pyannote/pyannote-audio) — 说话人分离由 [speaker-diarization-community-1](https://huggingface.co/pyannote/speaker-diarization-community-1) 模型驱动，由 [pyannoteAI](https://www.pyannote.ai) 以 [CC-BY-4.0](https://creativecommons.org/licenses/by/4.0/) 许可发布
- [silero-vad](https://github.com/snakers4/silero-vad)

出色的后端来自 [faster-whisper](https://github.com/guillaumekln/faster-whisper) 和 [CTranslate2](https://github.com/OpenNMT/CTranslate2)

以及[为本项目提供资金支持](https://www.buymeacoffee.com/maxhbain)的人们 🙏

最后，感谢本项目的开源[贡献者](https://github.com/m-bain/whisperX/graphs/contributors)，是你们让项目持续前进并不断发现 bug。

<h2 align="left" id="cite">引用</h2>
如果你在研究中使用了本项目，请引用以下论文：

```bibtex
@article{bain2022whisperx,
  title={WhisperX: Time-Accurate Speech Transcription of Long-Form Audio},
  author={Bain, Max and Huh, Jaesung and Han, Tengda and Zisserman, Andrew},
  journal={INTERSPEECH 2023},
  year={2023}
}
```

如果你启用了 interleaved context（交错上下文），请同时引用以下论文：

```bibtex
@article{bain2026context,
  title={Context-Aware Interleaved Batching for WhisperX},
  author={Bain, Carlos and Bain, Max},
  journal={arXiv preprint arXiv:2608.31170v1},
  year={2026}
}
```
