'use strict';

const AUTO_MODEL = 'auto';

// Log levels are defined once here and shared by the logger, controller
// validation and the renderer's settings dropdown.
const LOG_LEVELS = Object.freeze(['debug', 'info', 'warn', 'error']);
const LOG_LEVEL_OPTIONS = Object.freeze([
  Object.freeze({ value: 'debug', label: '调试（debug，最详细）' }),
  Object.freeze({ value: 'info', label: '信息（info，默认）' }),
  Object.freeze({ value: 'warn', label: '警告（warn）' }),
  Object.freeze({ value: 'error', label: '错误（error，仅错误）' }),
]);

const MODELS = Object.freeze([
  { value: AUTO_MODEL, label: '自动 · 根据硬件选择' },
  { value: 'tiny', label: 'tiny · 最快', vramMiB: 1024 },
  { value: 'tiny.en', label: 'tiny.en · 英文专用', vramMiB: 1024 },
  { value: 'base', label: 'base · 较快', vramMiB: 1024 },
  { value: 'base.en', label: 'base.en · 英文专用', vramMiB: 1024 },
  { value: 'small', label: 'small · 均衡（默认）', vramMiB: 2048 },
  { value: 'small.en', label: 'small.en · 英文专用', vramMiB: 2048 },
  { value: 'medium', label: 'medium · 更准确', vramMiB: 5120 },
  { value: 'medium.en', label: 'medium.en · 英文专用', vramMiB: 5120 },
  { value: 'large-v2', label: 'large-v2 · 高精度', vramMiB: 10240 },
  { value: 'large-v3', label: 'large-v3 · 最高精度', vramMiB: 10240 },
  { value: 'large-v3-turbo', label: 'large-v3-turbo · 高精度更快', vramMiB: 6144 },
]);

// Auto-selection keeps 1 GiB of VRAM free for the display/OS and picks the
// largest model whose estimated requirement fits the remaining budget.
const GPU_MEMORY_RESERVE_MIB = 1024;
const GPU_MODEL_TIERS = Object.freeze([
  { model: 'large-v3', minUsableMiB: 10240 },
  { model: 'large-v3-turbo', minUsableMiB: 6144 },
  { model: 'medium', minUsableMiB: 5120 },
  { model: 'small', minUsableMiB: 2048 },
  { model: 'base', minUsableMiB: 1024 },
]);
const RAM_MODEL_TIERS = Object.freeze([
  { model: 'small', minBytes: 16 * 1024 * 1024 * 1024 },
  { model: 'base', minBytes: 8 * 1024 * 1024 * 1024 },
]);
const FALLBACK_AUTO_MODEL = 'small';

const DEVICES = Object.freeze([
  { value: 'auto', label: '自动（默认）' },
  { value: 'cpu', label: 'CPU' },
  { value: 'cuda', label: 'CUDA（NVIDIA）' },
]);

const FORMATS = Object.freeze([
  { value: 'all', label: '全部（txt / srt / vtt / tsv / json）' },
  { value: 'txt', label: 'TXT · 纯文本' },
  { value: 'srt', label: 'SRT · 字幕' },
  { value: 'vtt', label: 'VTT · 网页字幕' },
  { value: 'tsv', label: 'TSV · 时间戳表格' },
  { value: 'json', label: 'JSON · 完整数据' },
  { value: 'aud', label: 'AUD · Audacity 标签' },
]);

// Mirrors whisperx.utils.LANGUAGES (100 languages). Popular UI choices come first.
const LANGUAGE_LABELS = Object.freeze({
  en: '英语',
  zh: '中文（普通话）',
  de: '德语',
  es: '西班牙语',
  ru: '俄语',
  ko: '韩语',
  fr: '法语',
  ja: '日语',
  pt: '葡萄牙语',
  tr: '土耳其语',
  pl: '波兰语',
  ca: '加泰罗尼亚语',
  nl: '荷兰语',
  ar: '阿拉伯语',
  sv: '瑞典语',
  it: '意大利语',
  id: '印度尼西亚语',
  hi: '印地语',
  fi: '芬兰语',
  vi: '越南语',
  he: '希伯来语',
  uk: '乌克兰语',
  el: '希腊语',
  ms: '马来语',
  cs: '捷克语',
  ro: '罗马尼亚语',
  da: '丹麦语',
  hu: '匈牙利语',
  ta: '泰米尔语',
  no: '挪威语',
  th: '泰语',
  ur: '乌尔都语',
  hr: '克罗地亚语',
  bg: '保加利亚语',
  lt: '立陶宛语',
  la: '拉丁语',
  mi: '毛利语',
  ml: '马拉雅拉姆语',
  cy: '威尔士语',
  sk: '斯洛伐克语',
  te: '泰卢固语',
  fa: '波斯语',
  lv: '拉脱维亚语',
  bn: '孟加拉语',
  sr: '塞尔维亚语',
  az: '阿塞拜疆语',
  sl: '斯洛文尼亚语',
  kn: '卡纳达语',
  et: '爱沙尼亚语',
  mk: '马其顿语',
  br: '布列塔尼语',
  eu: '巴斯克语',
  is: '冰岛语',
  hy: '亚美尼亚语',
  ne: '尼泊尔语',
  mn: '蒙古语',
  bs: '波斯尼亚语',
  kk: '哈萨克语',
  sq: '阿尔巴尼亚语',
  sw: '斯瓦希里语',
  gl: '加利西亚语',
  mr: '马拉地语',
  pa: '旁遮普语',
  si: '僧伽罗语',
  km: '高棉语',
  sn: '绍纳语',
  yo: '约鲁巴语',
  so: '索马里语',
  af: '南非荷兰语',
  oc: '奥克语',
  ka: '格鲁吉亚语',
  be: '白俄罗斯语',
  tg: '塔吉克语',
  sd: '信德语',
  gu: '古吉拉特语',
  am: '阿姆哈拉语',
  yi: '意第绪语',
  lo: '老挝语',
  uz: '乌兹别克语',
  fo: '法罗语',
  ht: '海地克里奥尔语',
  ps: '普什图语',
  tk: '土库曼语',
  nn: '新挪威语',
  mt: '马耳他语',
  sa: '梵语',
  lb: '卢森堡语',
  my: '缅甸语',
  bo: '藏语',
  tl: '他加禄语',
  mg: '马尔加什语',
  as: '阿萨姆语',
  tt: '鞑靼语',
  haw: '夏威夷语',
  ln: '林加拉语',
  ha: '豪萨语',
  ba: '巴什基尔语',
  jw: '爪哇语',
  su: '巽他语',
  yue: '中文（粤语）',
});

const LANGUAGE_ORDER = Object.freeze([
  'zh', 'yue', 'en', 'ja', 'ko', 'fr', 'de', 'es', 'ru', 'pt', 'it', 'ar', 'hi',
  'th', 'vi', 'id', 'tr', 'nl', 'pl', 'uk', 'he', 'sv', 'da', 'no', 'fi', 'cs',
  'ro', 'hu', 'el', 'ms', 'ca', 'ta', 'ur', 'hr', 'bg', 'lt', 'la', 'mi', 'ml',
  'cy', 'sk', 'te', 'fa', 'lv', 'bn', 'sr', 'az', 'sl', 'kn', 'et', 'mk', 'br',
  'eu', 'is', 'hy', 'ne', 'mn', 'bs', 'kk', 'sq', 'sw', 'gl', 'mr', 'pa', 'si',
  'km', 'sn', 'yo', 'so', 'af', 'oc', 'ka', 'be', 'tg', 'sd', 'gu', 'am', 'yi',
  'lo', 'uz', 'fo', 'ht', 'ps', 'tk', 'nn', 'mt', 'sa', 'lb', 'my', 'bo', 'tl',
  'mg', 'as', 'tt', 'haw', 'ln', 'ha', 'ba', 'jw', 'su',
]);

const LANGUAGES = Object.freeze([
  Object.freeze({ value: 'auto', label: '自动检测' }),
  ...LANGUAGE_ORDER.map((code) =>
    Object.freeze({ value: code, label: LANGUAGE_LABELS[code] || code })
  ),
]);

const DEFAULT_OPTIONS = Object.freeze({
  model: 'small',
  language: 'auto',
  device: 'auto',
  outputFormat: 'all',
  fastAlign: true,
  diarize: false,
  minSpeakers: null,
  maxSpeakers: null,
});

const LIMITS = Object.freeze({
  minSpeakers: 1,
  maxSpeakers: 99,
  logLines: 1000,
  logLineLength: 4000,
  monitorSampleIntervalMs: 2000,
  monitorGpuRetryMs: 30000,
  monitorGpuTimeoutMs: 1500,
  outputTextMaxBytes: 2 * 1024 * 1024,
});

function formatCapacityGiB(value, unit) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return '未知';
  const gib = unit === 'MiB' ? value / 1024 : value / (1024 * 1024 * 1024);
  const rounded = Number.isInteger(gib) ? gib : Number(gib.toFixed(1));
  return `${rounded} GB`;
}

/**
 * Picks a concrete WhisperX model for the "auto" option from the current
 * hardware. GPU VRAM wins when available (except on an explicit CPU device);
 * otherwise system RAM decides. Unknown hardware keeps the default model.
 */
function resolveAutoModel({
  device = 'auto',
  gpuTotalMemMiB = null,
  totalMemBytes = null,
} = {}) {
  const gpuMiB =
    typeof gpuTotalMemMiB === 'number' &&
    Number.isFinite(gpuTotalMemMiB) &&
    gpuTotalMemMiB > 0
      ? gpuTotalMemMiB
      : null;

  if (device !== 'cpu' && gpuMiB !== null) {
    const usableMiB = Math.max(0, gpuMiB - GPU_MEMORY_RESERVE_MIB);
    let model = 'tiny';
    for (const tier of GPU_MODEL_TIERS) {
      if (usableMiB >= tier.minUsableMiB) {
        model = tier.model;
        break;
      }
    }
    return {
      model,
      source: 'gpu',
      reason: `显卡显存 ${formatCapacityGiB(gpuMiB, 'MiB')}，可用约 ${formatCapacityGiB(usableMiB, 'MiB')}，选择 ${model}`,
    };
  }

  const ramBytes =
    typeof totalMemBytes === 'number' &&
    Number.isFinite(totalMemBytes) &&
    totalMemBytes > 0
      ? totalMemBytes
      : null;
  if (ramBytes !== null) {
    let model = 'tiny';
    for (const tier of RAM_MODEL_TIERS) {
      if (ramBytes >= tier.minBytes) {
        model = tier.model;
        break;
      }
    }
    const prefix =
      device === 'cpu' ? '设备为 CPU' : '未检测到可用 NVIDIA 显存';
    return {
      model,
      source: 'ram',
      reason: `${prefix}，系统内存 ${formatCapacityGiB(ramBytes, 'bytes')}，选择 ${model}`,
    };
  }

  return {
    model: FALLBACK_AUTO_MODEL,
    source: 'fallback',
    reason: `未检测到硬件信息，选择默认模型 ${FALLBACK_AUTO_MODEL}`,
  };
}

const AUDIO_EXTENSIONS = Object.freeze([
  'mp3', 'wav', 'm4a', 'm4b', 'flac', 'ogg', 'oga', 'opus', 'aac', 'wma',
  'aiff', 'aif', 'amr', '3gp', 'webm', 'mp4', 'mkv', 'mov', 'mpeg', 'mpg',
]);

const CATALOG = Object.freeze({
  models: MODELS,
  languages: LANGUAGES,
  devices: DEVICES,
  formats: FORMATS,
  logLevels: LOG_LEVEL_OPTIONS,
  defaults: DEFAULT_OPTIONS,
  limits: LIMITS,
});

const MODEL_VALUES = new Set(MODELS.map((item) => item.value));
const LANGUAGE_VALUES = new Set(LANGUAGES.map((item) => item.value));
const DEVICE_VALUES = new Set(DEVICES.map((item) => item.value));
const FORMAT_VALUES = new Set(FORMATS.map((item) => item.value));

module.exports = {
  AUTO_MODEL,
  CATALOG,
  DEFAULT_OPTIONS,
  LIMITS,
  LOG_LEVELS,
  LOG_LEVEL_OPTIONS,
  AUDIO_EXTENSIONS,
  MODEL_VALUES,
  LANGUAGE_VALUES,
  DEVICE_VALUES,
  FORMAT_VALUES,
  LANGUAGE_LABELS,
  resolveAutoModel,
};
