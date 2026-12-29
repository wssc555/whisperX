'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { AppError } = require('./errors');
const {
  AUTO_MODEL,
  DEFAULT_OPTIONS,
  LIMITS,
  MODEL_VALUES,
  LANGUAGE_VALUES,
  DEVICE_VALUES,
  FORMAT_VALUES,
} = require('./catalog');

const OUTPUT_FORMAT_EXTENSIONS = Object.freeze({
  all: Object.freeze(['txt', 'vtt', 'srt', 'tsv', 'json']),
  txt: Object.freeze(['txt']),
  srt: Object.freeze(['srt']),
  vtt: Object.freeze(['vtt']),
  tsv: Object.freeze(['tsv']),
  json: Object.freeze(['json']),
  aud: Object.freeze(['aud']),
});

const PHASE_RANK = Object.freeze({
  processing: -1,
  loading: 0,
  transcribing: 1,
  aligning: 2,
  diarizing: 3,
});

function pickOption(value, fallback, allowed, label) {
  const chosen = value === undefined ? fallback : value;
  if (typeof chosen !== 'string' || !allowed.has(chosen)) {
    throw new AppError('INVALID_OPTIONS', `不支持的${label}选项。`);
  }
  return chosen;
}

function normalizeSpeakerCount(value, label) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new AppError('INVALID_OPTIONS', `${label}必须是 1–${LIMITS.maxSpeakers} 的整数，或留空。`);
  }
  if (value < LIMITS.minSpeakers || value > LIMITS.maxSpeakers) {
    throw new AppError('INVALID_OPTIONS', `${label}必须是 1–${LIMITS.maxSpeakers} 的整数，或留空。`);
  }
  return value;
}

function normalizeOptions(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppError('INVALID_OPTIONS', '转写参数格式无效。');
  }

  const model = pickOption(raw.model, DEFAULT_OPTIONS.model, MODEL_VALUES, '模型');
  const language = pickOption(raw.language, DEFAULT_OPTIONS.language, LANGUAGE_VALUES, '语言');
  const device = pickOption(raw.device, DEFAULT_OPTIONS.device, DEVICE_VALUES, '设备');
  const outputFormat = pickOption(raw.outputFormat, DEFAULT_OPTIONS.outputFormat, FORMAT_VALUES, '输出格式');

  const fastAlign =
    raw.fastAlign === undefined ? DEFAULT_OPTIONS.fastAlign : raw.fastAlign;
  if (typeof fastAlign !== 'boolean') {
    throw new AppError('INVALID_OPTIONS', '加速强制对齐选项无效。');
  }

  const diarize = raw.diarize === undefined ? DEFAULT_OPTIONS.diarize : raw.diarize;
  if (typeof diarize !== 'boolean') {
    throw new AppError('INVALID_OPTIONS', '说话人分离选项无效。');
  }

  let minSpeakers = null;
  let maxSpeakers = null;
  if (diarize) {
    minSpeakers = normalizeSpeakerCount(raw.minSpeakers, '最少说话人数');
    maxSpeakers = normalizeSpeakerCount(raw.maxSpeakers, '最多说话人数');
    if (minSpeakers !== null && maxSpeakers !== null && minSpeakers > maxSpeakers) {
      throw new AppError('INVALID_OPTIONS', '最少说话人数不能大于最多说话人数。');
    }
  }

  return {
    model,
    language,
    device,
    outputFormat,
    fastAlign,
    diarize,
    minSpeakers,
    maxSpeakers,
  };
}

function assertPathString(value, label) {
  if (typeof value !== 'string' || value.length === 0 || value.includes('\0')) {
    throw new AppError('INVALID_REQUEST', `${label}无效。`);
  }
}

/**
 * Builds the exact argv passed to the configured Python interpreter.
 * Audio stays at its original path; only the path string is given to WhisperX.
 */
function buildCliArgs({ audioPath, outputDir, options }) {
  assertPathString(audioPath, '音频路径');
  assertPathString(outputDir, '输出目录');

  const normalized = normalizeOptions(options);
  if (normalized.model === AUTO_MODEL) {
    throw new AppError('INVALID_OPTIONS', '自动模型需先根据硬件配置解析。');
  }
  const args = [
    '-u',
    '-m',
    'whisperx',
    audioPath,
    '--model',
    normalized.model,
    '--output_dir',
    outputDir,
    '--output_format',
    normalized.outputFormat,
    '--log-level',
    'info',
    '--print_progress',
    'True',
    '--verbose',
    'True',
    '--fast_align',
    normalized.fastAlign ? 'True' : 'False',
  ];

  if (normalized.language !== 'auto') {
    args.push('--language', normalized.language);
  }
  if (normalized.device !== 'auto') {
    args.push('--device', normalized.device);
  }
  if (normalized.diarize) {
    args.push('--diarize');
    if (normalized.minSpeakers !== null) {
      args.push('--min_speakers', String(normalized.minSpeakers));
    }
    if (normalized.maxSpeakers !== null) {
      args.push('--max_speakers', String(normalized.maxSpeakers));
    }
  }

  return args;
}

function expectedOutputFiles(audioPath, outputFormat) {
  const extensions = OUTPUT_FORMAT_EXTENSIONS[outputFormat];
  if (!extensions) {
    throw new AppError('INVALID_OPTIONS', '不支持的输出格式选项。');
  }
  const base = path.parse(audioPath).name;
  return extensions.map((extension) => `${base}.${extension}`);
}

function findExistingOutputFiles(outputDir, audioPath, outputFormat, fsImpl = fs) {
  const existing = [];
  for (const name of expectedOutputFiles(audioPath, outputFormat)) {
    try {
      fsImpl.lstatSync(path.join(outputDir, name));
      existing.push(name);
    } catch (error) {
      if (!error || (error.code !== 'ENOENT' && error.code !== 'ENOTDIR')) {
        // Unreadable entries are treated as possible conflicts rather than overwritten silently.
        existing.push(name);
      }
    }
  }
  return existing;
}

/**
 * Best-effort stage mapping from WhisperX log lines. Success is decided only by
 * the process exit code; this never drives completion.
 */
function inferPhase(line, currentPhase = 'processing') {
  if (typeof line !== 'string' || !line.trim()) return currentPhase;
  const text = line.trim();
  const currentRank = Object.prototype.hasOwnProperty.call(PHASE_RANK, currentPhase)
    ? PHASE_RANK[currentPhase]
    : -1;

  let candidate = null;

  // WhisperX emits no log line when it writes result files, so there is no
  // "writing" phase; completion is signaled by the process exit code alone.
  if (
    /Performing alignment|Loading alignment model|Downloading NLTK|align model/i.test(text) ||
    /No default alignment model/i.test(text)
  ) {
    candidate = 'aligning';
  } else if (
    /Performing diarization|Loading diarization model|No --hf_token|speaker diarization/i.test(text)
  ) {
    candidate = 'diarizing';
  } else if (/Performing transcription|Detected language:/i.test(text)) {
    candidate = 'transcribing';
  } else if (
    /Compute type not specified|CTranslate2 does not support|No language specified, language will be detected/i.test(text) ||
    /Pyannote VAD is not available|Use manually assigned vad_model|Downloading model|Loading Whisper model/i.test(text) ||
    /Performing voice activity detection/i.test(text)
  ) {
    candidate = 'loading';
  }

  if (!candidate) return currentPhase;
  if (PHASE_RANK[candidate] < currentRank) return currentPhase;
  return candidate;
}

const LOG_PREFIX_RE =
  /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} - [^-]+ - [A-Z]+ - (.*)$/;

function stripLogPrefix(line) {
  const match = LOG_PREFIX_RE.exec(line);
  return match ? match[1] : line;
}

/**
 * WhisperX prints per-stage progress lines such as "Progress: 42.50%...".
 * Returns the numeric percent (0-100) or null when the line is not progress.
 */
function parseProgressLine(line) {
  if (typeof line !== 'string') return null;
  const trimmed = line.trim();
  if (!trimmed) return null;
  const stripped = stripLogPrefix(trimmed).trim();
  const match = /^Progress:\s*([\d.]+)%/.exec(stripped);
  if (!match) return null;
  const percent = Number(match[1]);
  if (!Number.isFinite(percent) || percent < 0 || percent > 100) return null;
  return percent;
}

/**
 * Extracts the text payload from a WhisperX verbose transcript line such as
 * "Transcript: [0.00 --> 5.50] Hello world". Returns null for other lines.
 */
function parseTranscriptLine(line) {
  if (typeof line !== 'string') return null;
  const cleaned = stripLogPrefix(line).trim();
  if (!cleaned) return null;
  const match = /^Transcript:\s*\[[\d.]+\s*-->\s*[\d.]+\]\s?(.*)$/.exec(cleaned);
  if (!match) return null;
  const text = match[1].trim();
  return text || null;
}

function truncateText(text, maxLength) {
  if (text.length <= maxLength) return text;
  return `${text.slice(0, Math.max(0, maxLength - 1))}…`;
}

const ERROR_LINE_RE =
  /\b[A-Za-z_]*Error\b|\b[A-Za-z_]*Exception\b|Traceback|Failed to|No such file|Permission denied|not found|Cannot|Unable to|out of memory|fatal/i;
const WARNING_LINE_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} - [^-]+ - WARNING - /;

/**
 * Extract a concise failure detail from the most recent log lines.
 * Never used to decide success.
 */
function extractErrorDetail(logs) {
  if (!Array.isArray(logs) || logs.length === 0) return '';

  let fallback = '';
  for (let index = logs.length - 1; index >= 0; index -= 1) {
    const entry = logs[index];
    if (!entry || entry.stream === 'system' || typeof entry.text !== 'string') continue;
    const raw = entry.text.trim();
    if (!raw) continue;

    const stripped = stripLogPrefix(raw).trim();
    if (entry.stream === 'stderr' && !fallback) {
      fallback = stripped;
    }
    if (WARNING_LINE_RE.test(raw)) continue;
    if (ERROR_LINE_RE.test(stripped)) {
      return truncateText(stripped, 320);
    }
  }

  return truncateText(fallback || '请查看下方日志。', 320);
}

function describeSpawnError(error, pythonPath) {
  const target = pythonPath ? `（${pythonPath}）` : '';
  if (error && error.code === 'ENOENT') {
    return `无法启动 Python：找不到可执行文件${target}。请在设置中检查解释器路径。`;
  }
  if (error && (error.code === 'EACCES' || error.code === 'EPERM')) {
    return `无法启动 Python：没有执行权限${target}。`;
  }
  const detail = error && error.message ? error.message : '未知错误';
  return `无法启动 Python${target}：${detail}`;
}

module.exports = {
  OUTPUT_FORMAT_EXTENSIONS,
  normalizeOptions,
  buildCliArgs,
  expectedOutputFiles,
  findExistingOutputFiles,
  inferPhase,
  parseProgressLine,
  parseTranscriptLine,
  extractErrorDetail,
  describeSpawnError,
  truncateText,
};
