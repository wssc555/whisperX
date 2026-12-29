'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  AUTO_MODEL,
  CATALOG,
  DEFAULT_OPTIONS,
  LANGUAGE_LABELS,
  MODEL_VALUES,
  LANGUAGE_VALUES,
  DEVICE_VALUES,
  FORMAT_VALUES,
  resolveAutoModel,
} = require('../main/catalog');
const {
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
} = require('../main/cli');

function assertAppError(fn, code) {
  assert.throws(fn, (error) => {
    assert.equal(error.name, 'AppError');
    assert.equal(error.code, code);
    return true;
  });
}

test('catalog exposes complete language, model, device and format lists', () => {
  assert.equal(Object.keys(LANGUAGE_LABELS).length, 100);
  assert.equal(CATALOG.languages.length, 101);
  assert.deepEqual(
    CATALOG.logLevels.map((item) => item.value),
    ['debug', 'info', 'warn', 'error']
  );
  assert.ok(CATALOG.logLevels.every((item) => typeof item.label === 'string' && item.label));
  const values = CATALOG.languages.map((item) => item.value);
  assert.equal(new Set(values).size, 101);
  assert.equal(values[0], 'auto');
  for (const code of Object.keys(LANGUAGE_LABELS)) {
    assert.ok(LANGUAGE_VALUES.has(code), `missing language ${code}`);
  }
  assert.ok(MODEL_VALUES.has(DEFAULT_OPTIONS.model));
  assert.ok(LANGUAGE_VALUES.has(DEFAULT_OPTIONS.language));
  assert.ok(DEVICE_VALUES.has(DEFAULT_OPTIONS.device));
  assert.ok(FORMAT_VALUES.has(DEFAULT_OPTIONS.outputFormat));
  assert.deepEqual(DEFAULT_OPTIONS, {
    model: 'small',
    language: 'auto',
    device: 'auto',
    outputFormat: 'all',
    fastAlign: true,
    diarize: false,
    minSpeakers: null,
    maxSpeakers: null,
  });
});

test('model catalog exposes auto option and VRAM estimates', () => {
  assert.equal(CATALOG.models[0].value, AUTO_MODEL);
  assert.equal(MODEL_VALUES.has(AUTO_MODEL), true);
  const concrete = CATALOG.models.filter((item) => item.value !== AUTO_MODEL);
  assert.equal(concrete.length, 11);
  for (const model of concrete) {
    assert.equal(typeof model.vramMiB, 'number', `missing vramMiB for ${model.value}`);
    assert.ok(model.vramMiB > 0, `invalid vramMiB for ${model.value}`);
  }
});

test('resolveAutoModel picks a model from GPU VRAM, system RAM, or the fallback', () => {
  const GIB = 1024 ** 3;
  assert.equal(resolveAutoModel({ device: 'auto', gpuTotalMemMiB: 16384 }).model, 'large-v3');
  assert.equal(resolveAutoModel({ device: 'auto', gpuTotalMemMiB: 12288 }).model, 'large-v3');
  assert.equal(resolveAutoModel({ device: 'auto', gpuTotalMemMiB: 8192 }).model, 'large-v3-turbo');
  assert.equal(resolveAutoModel({ device: 'auto', gpuTotalMemMiB: 7168 }).model, 'large-v3-turbo');
  assert.equal(resolveAutoModel({ device: 'auto', gpuTotalMemMiB: 6144 }).model, 'medium');
  assert.equal(resolveAutoModel({ device: 'auto', gpuTotalMemMiB: 4096 }).model, 'small');
  assert.equal(resolveAutoModel({ device: 'auto', gpuTotalMemMiB: 2048 }).model, 'base');
  assert.equal(resolveAutoModel({ device: 'auto', gpuTotalMemMiB: 1024 }).model, 'tiny');

  // An explicit CPU device ignores GPU VRAM and uses the RAM tiers.
  assert.equal(
    resolveAutoModel({ device: 'cpu', gpuTotalMemMiB: 24576, totalMemBytes: 16 * GIB }).model,
    'small'
  );
  assert.equal(resolveAutoModel({ device: 'auto', totalMemBytes: 16 * GIB }).model, 'small');
  assert.equal(resolveAutoModel({ device: 'auto', totalMemBytes: 8 * GIB }).model, 'base');
  assert.equal(resolveAutoModel({ device: 'auto', totalMemBytes: 4 * GIB }).model, 'tiny');

  const fallback = resolveAutoModel({});
  assert.equal(fallback.model, 'small');
  assert.equal(fallback.source, 'fallback');

  const gpuOutcome = resolveAutoModel({ device: 'auto', gpuTotalMemMiB: 8192 });
  assert.equal(gpuOutcome.source, 'gpu');
  assert.match(gpuOutcome.reason, /8 GB/);
  assert.match(gpuOutcome.reason, /large-v3-turbo/);
  for (const model of ['large-v3', 'large-v3-turbo', 'medium', 'small', 'base', 'tiny']) {
    assert.ok(MODEL_VALUES.has(model), `missing model ${model}`);
  }
});

test('normalizeOptions fills CLI defaults and validates every field', () => {
  assert.deepEqual(normalizeOptions({}), DEFAULT_OPTIONS);
  assert.equal(normalizeOptions({ model: 'auto' }).model, 'auto');

  const full = normalizeOptions({
    model: 'large-v3',
    language: 'zh',
    device: 'cpu',
    outputFormat: 'srt',
    fastAlign: false,
    diarize: true,
    minSpeakers: 2,
    maxSpeakers: 4,
  });
  assert.deepEqual(full, {
    model: 'large-v3',
    language: 'zh',
    device: 'cpu',
    outputFormat: 'srt',
    fastAlign: false,
    diarize: true,
    minSpeakers: 2,
    maxSpeakers: 4,
  });

  // Speaker counts are ignored when diarization is disabled.
  assert.deepEqual(
    normalizeOptions({ diarize: false, minSpeakers: 50, maxSpeakers: 1 }),
    DEFAULT_OPTIONS
  );

  assertAppError(() => normalizeOptions(null), 'INVALID_OPTIONS');
  assertAppError(() => normalizeOptions([]), 'INVALID_OPTIONS');
  assertAppError(() => normalizeOptions({ model: 'evil' }), 'INVALID_OPTIONS');
  assertAppError(() => normalizeOptions({ language: 'xx' }), 'INVALID_OPTIONS');
  assertAppError(() => normalizeOptions({ device: 'tpu' }), 'INVALID_OPTIONS');
  assertAppError(() => normalizeOptions({ outputFormat: 'docx' }), 'INVALID_OPTIONS');
  assertAppError(() => normalizeOptions({ fastAlign: 'yes' }), 'INVALID_OPTIONS');
  assertAppError(() => normalizeOptions({ diarize: 'yes' }), 'INVALID_OPTIONS');
  assertAppError(
    () => normalizeOptions({ diarize: true, minSpeakers: 0 }),
    'INVALID_OPTIONS'
  );
  assertAppError(
    () => normalizeOptions({ diarize: true, maxSpeakers: 100 }),
    'INVALID_OPTIONS'
  );
  assertAppError(
    () => normalizeOptions({ diarize: true, minSpeakers: 1.5 }),
    'INVALID_OPTIONS'
  );
  assertAppError(
    () => normalizeOptions({ diarize: true, minSpeakers: '2' }),
    'INVALID_OPTIONS'
  );
  assertAppError(
    () => normalizeOptions({ diarize: true, minSpeakers: 5, maxSpeakers: 2 }),
    'INVALID_OPTIONS'
  );
});

test('buildCliArgs passes raw paths as separate argv items without a shell string', () => {
  const audioPath = 'C:\\音频 目录\\my "talk" & $(echo nope).wav';
  const outputDir = 'D:\\输出 目录';

  const defaults = buildCliArgs({ audioPath, outputDir, options: {} });
  assert.ok(Array.isArray(defaults));
  assert.deepEqual(defaults.slice(0, 4), ['-u', '-m', 'whisperx', audioPath]);
  assert.equal(defaults[defaults.indexOf('--model') + 1], 'small');
  assertAppError(
    () => buildCliArgs({ audioPath, outputDir, options: { model: 'auto' } }),
    'INVALID_OPTIONS'
  );
  assert.equal(defaults[defaults.indexOf('--output_dir') + 1], outputDir);
  assert.equal(defaults[defaults.indexOf('--output_format') + 1], 'all');
  assert.equal(defaults[defaults.indexOf('--log-level') + 1], 'info');
  assert.equal(defaults[defaults.indexOf('--print_progress') + 1], 'True');
  assert.equal(defaults[defaults.indexOf('--verbose') + 1], 'True');
  assert.equal(defaults[defaults.indexOf('--fast_align') + 1], 'True');
  assert.ok(!defaults.includes('--language'));
  assert.ok(!defaults.includes('--device'));
  assert.ok(!defaults.includes('--diarize'));
  assert.ok(defaults.every((item) => typeof item === 'string'));

  const configured = buildCliArgs({
    audioPath,
    outputDir,
    options: {
      model: 'large-v3-turbo',
      language: 'zh',
      device: 'cuda',
      outputFormat: 'srt',
      fastAlign: false,
      diarize: true,
      minSpeakers: 2,
      maxSpeakers: 6,
    },
  });
  assert.equal(configured[3], audioPath);
  assert.equal(configured[configured.indexOf('--model') + 1], 'large-v3-turbo');
  assert.equal(configured[configured.indexOf('--language') + 1], 'zh');
  assert.equal(configured[configured.indexOf('--device') + 1], 'cuda');
  assert.equal(configured[configured.indexOf('--output_format') + 1], 'srt');
  assert.equal(configured[configured.indexOf('--log-level') + 1], 'info');
  assert.equal(configured[configured.indexOf('--verbose') + 1], 'True');
  assert.equal(configured[configured.indexOf('--fast_align') + 1], 'False');
  assert.ok(configured.includes('--diarize'));
  assert.equal(configured[configured.indexOf('--min_speakers') + 1], '2');
  assert.equal(configured[configured.indexOf('--max_speakers') + 1], '6');

  assertAppError(() => buildCliArgs({ audioPath: '', outputDir, options: {} }), 'INVALID_REQUEST');
  assertAppError(
    () => buildCliArgs({ audioPath: 'bad\0path.wav', outputDir, options: {} }),
    'INVALID_REQUEST'
  );
  assertAppError(
    () => buildCliArgs({ audioPath, outputDir: '', options: {} }),
    'INVALID_REQUEST'
  );
  assertAppError(
    () => buildCliArgs({ audioPath, outputDir, options: { model: 'evil' } }),
    'INVALID_OPTIONS'
  );
});

test('parseProgressLine accepts WhisperX progress lines and rejects other output', () => {
  assert.equal(parseProgressLine('Progress: 42.50%...'), 42.5);
  assert.equal(parseProgressLine('Progress: 0.00%...'), 0);
  assert.equal(parseProgressLine('Progress: 100.00%...'), 100);
  assert.equal(
    parseProgressLine('2026-12-29 10:00:00 - whisperx.asr - INFO - Progress: 63.25%...'),
    63.25
  );
  assert.equal(parseProgressLine('Performing transcription...'), null);
  assert.equal(parseProgressLine('Progress: nope%'), null);
  assert.equal(parseProgressLine('Progress: 101%...'), null);
  assert.equal(parseProgressLine('Progress: -1%...'), null);
  assert.equal(parseProgressLine('prefix Progress: 10%...'), null);
  assert.equal(parseProgressLine(''), null);
  assert.equal(parseProgressLine(null), null);
});

test('parseTranscriptLine extracts transcript payloads and ignores unrelated lines', () => {
  assert.equal(parseTranscriptLine('Transcript: [0.0 --> 5.5] 你好'), '你好');
  assert.equal(
    parseTranscriptLine('Transcript: [1.20 --> 3.40] hello [world]  spaced  '),
    'hello [world]  spaced'
  );
  assert.equal(
    parseTranscriptLine(
      '2026-12-29 10:00:00 - whisperx.asr - INFO - Transcript: [0.00 --> 1.00] prefixed text'
    ),
    'prefixed text'
  );
  assert.equal(parseTranscriptLine('Transcript: [0.0 --> 5.5]'), null);
  assert.equal(parseTranscriptLine('Transcript: no arrow'), null);
  assert.equal(parseTranscriptLine('Performing transcription...'), null);
  assert.equal(parseTranscriptLine('Progress: 10.00%...'), null);
  assert.equal(parseTranscriptLine(''), null);
  assert.equal(parseTranscriptLine(null), null);
});

test('expectedOutputFiles mirrors WhisperX writer file naming', () => {
  assert.deepEqual(expectedOutputFiles('C:\\media\\my.talk.wav', 'all'), [
    'my.talk.txt',
    'my.talk.vtt',
    'my.talk.srt',
    'my.talk.tsv',
    'my.talk.json',
  ]);
  assert.deepEqual(expectedOutputFiles('/tmp/audio.m4a', 'srt'), ['audio.srt']);
  assert.deepEqual(expectedOutputFiles('/tmp/audio.m4a', 'aud'), ['audio.aud']);
  assertAppError(() => expectedOutputFiles('/tmp/audio.wav', 'exe'), 'INVALID_OPTIONS');
});

test('findExistingOutputFiles reports conflicts for the selected format only', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'whisperx-cli-test-'));
  try {
    const audioPath = path.join(dir, 'meeting.wav');
    fs.writeFileSync(audioPath, 'fake audio');
    fs.writeFileSync(path.join(dir, 'meeting.srt'), 'existing srt');
    fs.writeFileSync(path.join(dir, 'meeting.txt'), 'existing txt');
    fs.writeFileSync(path.join(dir, 'other.txt'), 'unrelated');

    assert.deepEqual(findExistingOutputFiles(dir, audioPath, 'all'), ['meeting.txt', 'meeting.srt']);
    assert.deepEqual(findExistingOutputFiles(dir, audioPath, 'txt'), ['meeting.txt']);
    assert.deepEqual(findExistingOutputFiles(dir, audioPath, 'srt'), ['meeting.srt']);
    assert.deepEqual(findExistingOutputFiles(dir, audioPath, 'json'), []);
    assert.deepEqual(findExistingOutputFiles(dir, audioPath, 'aud'), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('inferPhase maps known log lines monotonically and ignores unknown lines', () => {
  assert.equal(inferPhase('starting worker'), 'processing');
  assert.equal(
    inferPhase('2026-12-29 10:00:00 - whisperx.asr - INFO - Compute type not specified, defaulting to float32 for device cpu'),
    'loading'
  );
  assert.equal(
    inferPhase('2026-12-29 10:00:00 - whisperx.transcribe - INFO - Performing transcription...', 'loading'),
    'transcribing'
  );
  assert.equal(
    inferPhase('2026-12-29 10:00:00 - whisperx.asr - INFO - Detected language: zh (0.99) in first 30s of audio', 'transcribing'),
    'transcribing'
  );
  assert.equal(
    inferPhase('2026-12-29 10:00:00 - whisperx.alignment - INFO - Downloading NLTK punkt_tab data for sentence splitting...', 'transcribing'),
    'aligning'
  );
  assert.equal(
    inferPhase('2026-12-29 10:00:00 - whisperx.diarize - INFO - Loading diarization model: pyannote/speaker-diarization-community-1', 'aligning'),
    'diarizing'
  );
  assert.equal(
    inferPhase('2026-12-29 10:00:00 - whisperx.transcribe - WARNING - No --hf_token provided, needs to be saved in environment variable', 'aligning'),
    'diarizing'
  );
  assert.equal(
    inferPhase('2026-12-29 10:00:00 - whisperx.vads.pyannote - INFO - Performing voice activity detection using Pyannote...'),
    'loading'
  );
  assert.equal(
    inferPhase('2026-12-29 10:00:00 - whisperx.vads.silero - INFO - Performing voice activity detection using Silero...', 'transcribing'),
    'transcribing'
  );

  // Later phases never move backward on stray/duplicate lines.
  assert.equal(
    inferPhase('2026-12-29 10:00:00 - whisperx.asr - INFO - Compute type not specified, defaulting to float32 for device cpu', 'transcribing'),
    'transcribing'
  );
  assert.equal(inferPhase('2026-12-29 10:00:00 - whisperx.transcribe - INFO - Performing alignment...', 'diarizing'), 'diarizing');
  assert.equal(inferPhase('ordinary log line', 'aligning'), 'aligning');
  assert.equal(inferPhase('', 'loading'), 'loading');
});

test('extractErrorDetail finds the meaningful failure line and strips logger prefixes', () => {
  const logs = [
    {
      stream: 'stderr',
      text: '2026-12-29 10:00:00 - whisperx.asr - WARNING - Audio is shorter than 30s, language detection may be inaccurate',
    },
    { stream: 'stderr', text: 'Traceback (most recent call last):' },
    { stream: 'stderr', text: '  File "whisperx/transcribe.py", line 1, in transcribe' },
    {
      stream: 'stderr',
      text: '2026-12-29 10:00:01 - whisperx.audio - ERROR - RuntimeError: Failed to load audio: invalid data',
    },
    { stream: 'system', text: 'starting' },
  ];
  assert.equal(
    extractErrorDetail(logs),
    'RuntimeError: Failed to load audio: invalid data'
  );

  const onlyWarning = [
    {
      stream: 'stderr',
      text: '2026-12-29 10:00:00 - whisperx.asr - WARNING - Audio is shorter than 30s',
    },
  ];
  assert.equal(extractErrorDetail(onlyWarning), 'Audio is shorter than 30s');
  assert.equal(extractErrorDetail([]), '');
});

test('describeSpawnError and truncateText provide readable bounded messages', () => {
  const missing = new Error('spawn python ENOENT');
  missing.code = 'ENOENT';
  const missingMessage = describeSpawnError(missing, 'C:\\missing\\python.exe');
  assert.match(missingMessage, /找不到可执行文件/);
  assert.match(missingMessage, /C:\\missing\\python\.exe/);

  const denied = new Error('spawn python EACCES');
  denied.code = 'EACCES';
  assert.match(describeSpawnError(denied, '/usr/bin/python'), /没有执行权限/);
  assert.match(describeSpawnError(new Error('boom'), null), /boom/);

  assert.equal(truncateText('abcdef', 4), 'abc…');
  assert.equal(truncateText('abc', 4), 'abc');
});
