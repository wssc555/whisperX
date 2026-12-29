'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');

const { AppController, checkWritableDirectory } = require('../main/controller');
const { LIMITS } = require('../main/catalog');
const { formatLogDate } = require('../main/logger');

class FakeChild extends EventEmitter {
  constructor(pid) {
    super();
    this.pid = pid;
    this.stdout = new PassThrough();
    this.stderr = new PassThrough();
    this.killCalls = [];
  }

  kill(signal) {
    this.killCalls.push(signal || 'SIGTERM');
    return true;
  }

  destroy() {
    this.stdout.destroy();
    this.stderr.destroy();
  }
}

function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

function createFakeLogger() {
  const calls = [];
  const configured = [];
  let status = { dir: null, level: 'info', filePath: null, error: null };
  const logger = {
    calls,
    configured,
    onStatusChange: null,
    configure(config) {
      configured.push({ ...config });
      status = {
        dir: config.dir !== undefined ? config.dir : status.dir,
        level: config.level !== undefined ? config.level : status.level,
        filePath: config.dir ? path.join(config.dir, 'fake.log') : status.filePath,
        error: status.error,
      };
      return { ...status };
    },
    getStatus() {
      return { ...status };
    },
    setStatusError(error) {
      status = { ...status, error: error || null };
      if (typeof logger.onStatusChange === 'function') {
        logger.onStatusChange({ error: status.error });
      }
    },
    close() {},
  };
  for (const level of ['debug', 'info', 'warn', 'error']) {
    logger[level] = (scope, message) => {
      calls.push({ level, scope, message: String(message) });
    };
  }
  return logger;
}

function makeEnvironmentResult(pythonPath, overrides = {}) {
  return {
    ok: true,
    pythonPath,
    checkedAt: '2026-12-29T00:00:00.000Z',
    python: { ok: true, version: '3.10.22', error: null },
    whisperx: { ok: true, version: '3.8.7rc1', error: null },
    ffmpeg: { ok: true, version: '8.1.1', error: null },
    message: '本地环境已就绪。',
    ...overrides,
  };
}

function createHarness(overrides = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'whisperx-controller-test-'));
  const projectRoot = path.join(tmp, 'project');
  const userDataDir = path.join(tmp, 'user-data');
  const audioDir = path.join(tmp, 'audio');
  fs.mkdirSync(projectRoot, { recursive: true });
  fs.mkdirSync(audioDir, { recursive: true });
  fs.mkdirSync(userDataDir, { recursive: true });

  const audioPath = path.join(audioDir, 'demo audio.wav');
  fs.writeFileSync(audioPath, 'fake-audio-bytes', 'utf8');
  const fakePython = path.join(tmp, 'fake-python.exe');
  fs.writeFileSync(fakePython, '', 'utf8');

  const stateEvents = [];
  const logEvents = [];
  let logsResetCount = 0;
  const children = [];
  const spawnCalls = [];
  const killCalls = [];
  const forceKillCalls = [];
  const shellOpened = [];
  const checkCalls = [];
  const reportErrors = [];
  const defaultLogDir = overrides.defaultLogDir || path.join(tmp, 'logs');
  const fakeLogger = overrides.logger || createFakeLogger();
  let currentNow = 1000;

  const dialog = {
    results: [],
    calls: [],
    async showOpenDialog(...args) {
      this.calls.push(args);
      if (this.results.length === 0) throw new Error('No dialog result queued');
      return this.results.shift();
    },
  };

  const shell = {
    async openPath(target) {
      shellOpened.push(target);
      return '';
    },
  };

  const checkEnvironmentImpl =
    overrides.checkEnvironment ||
    (async ({ pythonPath }) => makeEnvironmentResult(pythonPath));

  const checkEnvironment = async (args) => {
    checkCalls.push(args);
    return checkEnvironmentImpl(args);
  };

  const resolvePython =
    overrides.resolvePython ||
    (({ customPath }) =>
      customPath
        ? { path: customPath, source: 'custom', found: true }
        : { path: fakePython, source: 'auto', found: true });

  const spawnImpl =
    overrides.spawnImpl ||
    ((command, args, options) => {
      const child = new FakeChild(4000 + children.length);
      children.push(child);
      spawnCalls.push({ command, args, options });
      return child;
    });

  const controller = new AppController({
    projectRoot,
    userDataDir,
    dialog,
    shell,
    getWindow: () => null,
    logger: fakeLogger,
    defaultLogDir,
    broadcast: {
      state(snapshot) {
        stateEvents.push(snapshot);
      },
      log(entry) {
        // Entries arrive singly or batched per tick.
        logEvents.push(...(Array.isArray(entry) ? entry : [entry]));
      },
      logsReset() {
        logsResetCount += 1;
      },
    },
    env: { PATH: path.join(tmp, 'bin') },
    platform: process.platform,
    fs,
    now: () => currentNow,
    spawnImpl,
    resolvePython,
    checkEnvironment,
    stopTimeoutMs: overrides.stopTimeoutMs,
    killProcessTree(pid, child) {
      killCalls.push({ pid, child });
    },
    forceKillProcessTree(pid, child) {
      forceKillCalls.push({ pid, child });
    },
    reportError(error) {
      reportErrors.push(error);
    },
  });

  function snapshot() {
    return controller.getState().state;
  }

  async function selectAudio(filePath = audioPath) {
    dialog.results.push({ canceled: false, filePaths: [filePath] });
    return controller.selectAudio();
  }

  async function selectOutputDir(dirPath) {
    dialog.results.push({ canceled: false, filePaths: [dirPath] });
    return controller.selectOutputDir();
  }

  function start(options = {}, extra = {}) {
    const current = snapshot();
    return controller.startTask({
      audioId: current.audio ? current.audio.id : 'missing-audio',
      outputId: current.output ? current.output.id : 'missing-output',
      options,
      ...extra,
    });
  }

  function setNow(value) {
    currentNow = value;
  }

  function cleanup() {
    for (const child of children) child.destroy();
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  return {
    controller,
    dialog,
    shell,
    projectRoot,
    userDataDir,
    audioDir,
    audioPath,
    fakePython,
    children,
    spawnCalls,
    killCalls,
    forceKillCalls,
    shellOpened,
    checkCalls,
    reportErrors,
    logger: fakeLogger,
    defaultLogDir,
    stateEvents,
    logEvents,
    get logsResetCount() {
      return logsResetCount;
    },
    snapshot,
    selectAudio,
    selectOutputDir,
    start,
    setNow,
    cleanup,
    get settingFilePath() {
      return path.join(userDataDir, 'settings.json');
    },
  };
}

const DEFAULT_OPTIONS = {
  model: 'small',
  language: 'auto',
  device: 'auto',
  outputFormat: 'all',
  diarize: false,
};

test('selectAudio stores a display path and defaults output to the audio folder', async () => {
  const h = createHarness();
  try {
    const rejected = await h.selectAudio(path.join(h.audioDir, 'missing.wav'));
    assert.equal(rejected.ok, false);
    assert.equal(rejected.code, 'AUDIO_UNAVAILABLE');
    assert.equal(h.snapshot().audio, null);

    const selected = await h.selectAudio();
    assert.equal(selected.ok, true);
    const state = h.snapshot();
    assert.equal(state.audio.name, 'demo audio.wav');
    assert.equal(state.audio.directory, h.audioDir);
    assert.equal(state.audio.fullPath, h.audioPath);
    assert.ok(state.audio.id);
    assert.equal(state.output.path, h.audioDir);
    assert.equal(state.output.isDefault, true);
    assert.ok(state.output.id);
    assert.equal(state.outputError, null);
    assert.deepEqual(fs.readdirSync(h.audioDir), ['demo audio.wav']);

    const firstAudioId = state.audio.id;
    const firstRevision = state.revision;
    h.dialog.results.push({ canceled: true, filePaths: [] });
    const canceled = await h.controller.selectAudio();
    assert.equal(canceled.ok, true);
    assert.equal(canceled.canceled, true);
    assert.equal(h.snapshot().revision, firstRevision);
    assert.equal(h.snapshot().audio.id, firstAudioId);
  } finally {
    h.cleanup();
  }
});

test('output directory can be changed and reset, and invalid selections are rejected', async () => {
  const empty = createHarness();
  try {
    const noAudio = await empty.controller.selectOutputDir();
    assert.equal(noAudio.ok, false);
    assert.equal(noAudio.code, 'NO_AUDIO');
  } finally {
    empty.cleanup();
  }

  const h = createHarness();
  try {
    await h.selectAudio();
    const defaultOutput = h.snapshot().output;
    const customDir = path.join(os.tmpdir(), `whisperx-custom-out-${process.pid}-${Date.now()}`);
    fs.mkdirSync(customDir, { recursive: true });
    try {
      const selected = await h.selectOutputDir(customDir);
      assert.equal(selected.ok, true);
      assert.equal(selected.state.output.path, customDir);
      assert.equal(selected.state.output.isDefault, false);
      assert.notEqual(selected.state.output.id, defaultOutput.id);

      const badDir = path.join(customDir, 'does-not-exist');
      const rejected = await h.selectOutputDir(badDir);
      assert.equal(rejected.ok, false);
      assert.equal(rejected.code, 'OUTPUT_UNWRITABLE');
      assert.equal(h.snapshot().output.path, customDir);

      const reset = h.controller.resetOutputDir();
      assert.equal(reset.ok, true);
      assert.equal(reset.state.output.path, h.audioDir);
      assert.equal(reset.state.output.isDefault, true);
    } finally {
      fs.rmSync(customDir, { recursive: true, force: true });
    }
  } finally {
    h.cleanup();
  }
});

test('startTask launches the original audio path, maps phases, and succeeds on exit code 0', async () => {
  const h = createHarness();
  try {
    await h.selectAudio();
    await h.controller.refreshEnvironment();
    assert.equal(h.snapshot().environment.status, 'ok');

    const started = await h.start(DEFAULT_OPTIONS);
    assert.equal(started.ok, true);
    assert.equal(started.state.task.status, 'starting');
    assert.equal(h.logsResetCount, 1);
    assert.equal(h.spawnCalls.length, 1);

    const spawnCall = h.spawnCalls[0];
    assert.equal(spawnCall.command, h.fakePython);
    assert.equal(spawnCall.args[3], h.audioPath);
    assert.deepEqual(spawnCall.args.slice(0, 3), ['-u', '-m', 'whisperx']);
    assert.equal(spawnCall.args[spawnCall.args.indexOf('--model') + 1], 'small');
    assert.equal(spawnCall.args[spawnCall.args.indexOf('--output_dir') + 1], h.audioDir);
    assert.equal(spawnCall.args[spawnCall.args.indexOf('--output_format') + 1], 'all');
    assert.equal(spawnCall.args[spawnCall.args.indexOf('--log-level') + 1], 'info');
    assert.equal(spawnCall.args.includes('--language'), false);
    assert.equal(spawnCall.args.includes('--device'), false);
    assert.equal(spawnCall.args.includes('--diarize'), false);
    assert.equal(spawnCall.options.cwd, h.projectRoot);
    assert.equal(spawnCall.options.shell, false);
    assert.equal(spawnCall.options.windowsHide, true);
    assert.deepEqual(spawnCall.options.stdio, ['ignore', 'pipe', 'pipe']);
    assert.equal(spawnCall.options.detached, process.platform !== 'win32');
    assert.equal(spawnCall.options.env.PYTHONUNBUFFERED, '1');
    assert.equal(spawnCall.options.env.PYTHONIOENCODING, 'utf-8');

    const child = h.children[0];
    assert.equal(h.snapshot().task.status, 'starting');
    const activeRefresh = await h.controller.checkEnvironment();
    assert.equal(activeRefresh.ok, false);
    assert.equal(activeRefresh.code, 'TASK_ACTIVE');
    const activeSelect = await h.controller.selectAudio();
    assert.equal(activeSelect.ok, false);
    assert.equal(activeSelect.code, 'TASK_ACTIVE');
    const duplicateStart = await h.start(DEFAULT_OPTIONS);
    assert.equal(duplicateStart.ok, false);
    assert.equal(duplicateStart.code, 'TASK_ACTIVE');

    child.emit('spawn');
    child.stdout.write(
      '2026-12-29 10:00:00 - whisperx.asr - INFO - Compute type not specified, defaulting to float32 for device cpu\n'
    );
    await flush();
    assert.equal(h.snapshot().task.status, 'running');
    assert.equal(h.snapshot().task.phase, 'loading');

    child.stdout.write('2026-12-29 10:00:01 - whisperx.transcribe - INFO - Performing transcription...\n');
    await flush();
    assert.equal(h.snapshot().task.phase, 'transcribing');

    child.stdout.write('2026-12-29 10:00:02 - whisperx.transcribe - INFO - Performing alignment...\n');
    await flush();
    assert.equal(h.snapshot().task.phase, 'aligning');

    child.stdout.write('2026-12-29 10:00:03 - whisperx.transcribe - INFO - Performing diar');
    child.stdout.write('ization...\n');
    await flush();
    assert.equal(h.snapshot().task.phase, 'diarizing');

    assert.equal(h.snapshot().task.output.path, h.audioDir);
    fs.writeFileSync(path.join(h.audioDir, 'demo audio.txt'), 'transcript', 'utf8');
    fs.writeFileSync(path.join(h.audioDir, 'demo audio.srt'), 'subtitle', 'utf8');

    h.setNow(3500);
    child.emit('close', 0, null);

    const finished = h.snapshot();
    assert.equal(finished.task.status, 'succeeded');
    assert.equal(finished.task.exitCode, 0);
    assert.equal(finished.task.startedAt, 1000);
    assert.equal(finished.task.finishedAt, 3500);
    assert.equal(finished.task.error, null);
    assert.deepEqual(finished.task.createdFiles, ['demo audio.txt', 'demo audio.srt']);
    assert.ok(h.logEvents.some((entry) => entry.stream === 'stdout' && entry.text.includes('Performing diarization')));
    assert.ok(h.logEvents.some((entry) => entry.stream === 'system' && entry.text.includes('已生成')));

    // Original audio is read in place; no copy was created.
    assert.equal(fs.readFileSync(h.audioPath, 'utf8'), 'fake-audio-bytes');
    assert.deepEqual(fs.readdirSync(h.audioDir).sort(), [
      'demo audio.srt',
      'demo audio.txt',
      'demo audio.wav',
    ]);

    const opened = await h.controller.openOutputDir();
    assert.equal(opened.ok, true);
    assert.deepEqual(h.shellOpened, [h.audioDir]);

    // Reloading state exposes the retained log buffer.
    const withLogs = h.controller.getState().state;
    assert.ok(Array.isArray(withLogs.logs));
    assert.ok(withLogs.logs.length >= 5);
    assert.equal(withLogs.logs[0].stream, 'system');
  } finally {
    h.cleanup();
  }
});

test('progress lines update task.progress per phase and never enter logs', async () => {
  const h = createHarness();
  try {
    await h.selectAudio();
    await h.controller.refreshEnvironment();
    h.setNow(1000);
    assert.equal((await h.start(DEFAULT_OPTIONS)).ok, true);
    const child = h.children[0];
    child.emit('spawn');

    h.setNow(2000);
    child.stdout.write(
      '2026-12-29 10:00:00 - whisperx.asr - INFO - Compute type not specified, defaulting to float32 for device cpu\n'
    );
    await flush();
    assert.equal(h.snapshot().task.phase, 'loading');
    assert.equal(h.snapshot().task.progress.percent, null);

    // Progress lines outside transcribing/aligning are discarded.
    h.setNow(3000);
    child.stdout.write('Progress: 55.00%...\n');
    await flush();
    assert.equal(h.snapshot().task.progress.percent, null);
    assert.equal(h.snapshot().logs.some((entry) => entry.text.includes('Progress:')), false);

    h.setNow(4000);
    child.stdout.write(
      '2026-12-29 10:00:01 - whisperx.transcribe - INFO - Performing transcription...\n'
    );
    await flush();
    assert.equal(h.snapshot().task.phase, 'transcribing');
    assert.equal(h.snapshot().task.progress.percent, null);
    assert.equal(h.snapshot().task.progress.stageStartedAt, 4000);

    h.setNow(5000);
    child.stdout.write('Progress: 40.00%...\n');
    await flush();
    let progress = h.snapshot().task.progress;
    assert.equal(progress.percent, 40);
    assert.equal(progress.phase, 'transcribing');
    assert.equal(progress.stageStartedAt, 4000);
    assert.equal(progress.updatedAt, 5000);
    assert.equal(h.snapshot().logs.some((entry) => entry.text.includes('Progress:')), false);
    assert.equal(h.stateEvents[h.stateEvents.length - 1].task.progress.percent, 40);

    // A stage change clears the previous percentage and restarts the stage clock.
    h.setNow(6000);
    child.stdout.write(
      '2026-12-29 10:00:02 - whisperx.transcribe - INFO - Performing alignment...\n'
    );
    await flush();
    progress = h.snapshot().task.progress;
    assert.equal(progress.percent, null);
    assert.equal(progress.phase, 'aligning');
    assert.equal(progress.stageStartedAt, 6000);

    h.setNow(7000);
    child.stdout.write('Progress: 25.00%...\n');
    await flush();
    progress = h.snapshot().task.progress;
    assert.equal(progress.percent, 25);
    assert.equal(progress.phase, 'aligning');
    assert.equal(progress.stageStartedAt, 6000);
    assert.equal(progress.updatedAt, 7000);

    // Diarization has no numeric progress and must not inherit alignment's 25%.
    h.setNow(8000);
    child.stdout.write(
      '2026-12-29 10:00:03 - whisperx.transcribe - INFO - Performing diarization...\n'
    );
    await flush();
    assert.equal(h.snapshot().task.phase, 'diarizing');
    assert.equal(h.snapshot().task.progress.percent, null);
    child.stdout.write('Progress: 90.00%...\n');
    await flush();
    assert.equal(h.snapshot().task.progress.percent, null);
    assert.equal(h.snapshot().logs.some((entry) => entry.text.includes('Progress:')), false);

    child.emit('close', 0, null);
    h.setNow(9000);
    assert.equal((await h.start(DEFAULT_OPTIONS)).ok, true);
    assert.equal(h.snapshot().task.progress, null);
  } finally {
    h.cleanup();
  }
});

test('setMonitorEnabled validates input, persists, and stays allowed while running', async () => {
  const h = createHarness();
  try {
    const monitorCalls = [];
    h.controller.monitor = {
      setEnabled(value) {
        monitorCalls.push(value);
      },
    };

    const invalid = await h.controller.setMonitorEnabled('yes');
    assert.equal(invalid.ok, false);
    assert.equal(invalid.code, 'INVALID_REQUEST');
    assert.equal(h.snapshot().settings.monitorEnabled, true);
    assert.deepEqual(monitorCalls, []);

    const off = await h.controller.setMonitorEnabled(false);
    assert.equal(off.ok, true);
    assert.equal(h.snapshot().settings.monitorEnabled, false);
    assert.deepEqual(monitorCalls, [false]);
    assert.equal(JSON.parse(fs.readFileSync(h.settingFilePath, 'utf8')).monitorEnabled, false);

    await h.selectAudio();
    await h.controller.refreshEnvironment();
    assert.equal((await h.start(DEFAULT_OPTIONS)).ok, true);
    h.children[0].emit('spawn');
    await flush();

    const on = await h.controller.setMonitorEnabled(true);
    assert.equal(on.ok, true);
    assert.equal(h.snapshot().settings.monitorEnabled, true);
    assert.deepEqual(monitorCalls, [false, true]);

    const blocked = await h.controller.runDiagnostics();
    assert.equal(blocked.ok, false);
    assert.equal(blocked.code, 'TASK_ACTIVE');

    h.children[0].emit('close', 0, null);
  } finally {
    h.cleanup();
  }
});

test('startTask resolves the auto model from GPU VRAM and logs the choice', async () => {
  const h = createHarness();
  try {
    h.controller.monitor = {
      async getGpuMemoryTotalMiB() {
        return 8192;
      },
    };
    h.controller.totalmem = () => 16 * 1024 ** 3;
    await h.selectAudio();
    await h.controller.refreshEnvironment();

    const started = await h.start({ ...DEFAULT_OPTIONS, model: 'auto' });
    assert.equal(started.ok, true);
    await flush();

    const args = h.spawnCalls[0].args;
    assert.equal(args[args.indexOf('--model') + 1], 'large-v3-turbo');
    assert.equal(started.state.task.output.model, 'large-v3-turbo');
    assert.ok(
      h.logEvents.some(
        (entry) => entry.stream === 'system' && entry.text.includes('自动选择模型：large-v3-turbo')
      )
    );
    assert.ok(h.logEvents.some((entry) => entry.text.includes('显卡显存 8 GB')));
    h.children[0].emit('close', 0, null);
  } finally {
    h.cleanup();
  }
});

test('startTask resolves the auto model from system RAM when no GPU is available', async () => {
  const h = createHarness();
  try {
    h.controller.monitor = {
      async getGpuMemoryTotalMiB() {
        return null;
      },
    };
    h.controller.totalmem = () => 8 * 1024 ** 3;
    await h.selectAudio();
    await h.controller.refreshEnvironment();

    const started = await h.start({ ...DEFAULT_OPTIONS, model: 'auto' });
    assert.equal(started.ok, true);
    await flush();

    const args = h.spawnCalls[0].args;
    assert.equal(args[args.indexOf('--model') + 1], 'base');
    assert.ok(h.logEvents.some((entry) => entry.text.includes('系统内存 8 GB')));
    h.children[0].emit('close', 0, null);
  } finally {
    h.cleanup();
  }
});

test('diarization flags and speaker limits are passed only when enabled', async () => {
  const h = createHarness();
  try {
    await h.selectAudio();
    await h.controller.refreshEnvironment();
    const started = await h.start({
      model: 'large-v3',
      language: 'zh',
      device: 'cuda',
      outputFormat: 'srt',
      fastAlign: false,
      diarize: true,
      minSpeakers: 2,
      maxSpeakers: 5,
    });
    assert.equal(started.ok, true);
    const args = h.spawnCalls[0].args;
    assert.equal(args[args.indexOf('--model') + 1], 'large-v3');
    assert.equal(args[args.indexOf('--language') + 1], 'zh');
    assert.equal(args[args.indexOf('--device') + 1], 'cuda');
    assert.equal(args[args.indexOf('--output_format') + 1], 'srt');
    assert.equal(args[args.indexOf('--fast_align') + 1], 'False');
    assert.ok(args.includes('--diarize'));
    assert.equal(args[args.indexOf('--min_speakers') + 1], '2');
    assert.equal(args[args.indexOf('--max_speakers') + 1], '5');
    h.children[0].emit('close', 1, null);
  } finally {
    h.cleanup();
  }
});

test('nonzero exit reports a readable error with retained logs and allows retry', async () => {
  const h = createHarness();
  try {
    await h.selectAudio();
    await h.controller.refreshEnvironment();
    assert.equal((await h.start(DEFAULT_OPTIONS)).ok, true);
    const child = h.children[0];
    child.emit('spawn');
    child.stderr.write('Traceback (most recent call last):\n');
    child.stderr.write(
      '2026-12-29 10:00:01 - whisperx.audio - ERROR - RuntimeError: Failed to load audio: bad data\n'
    );
    await flush();

    h.setNow(2500);
    child.emit('close', 2, null);
    const failed = h.snapshot().task;
    assert.equal(failed.status, 'failed');
    assert.equal(failed.exitCode, 2);
    assert.equal(failed.finishedAt, 2500);
    assert.match(failed.error, /退出码 2/);
    assert.match(failed.error, /RuntimeError: Failed to load audio: bad data/);
    assert.ok(h.logEvents.some((entry) => entry.stream === 'stderr' && entry.text.includes('RuntimeError')));
    assert.ok(h.logEvents.some((entry) => entry.stream === 'system' && entry.text.includes('WhisperX 运行失败')));
    assert.equal(h.controller.getState().state.logs.length >= 4, true);

    const openRejected = await h.controller.openOutputDir();
    assert.equal(openRejected.ok, false);
    assert.equal(openRejected.code, 'NO_RESULT');

    // The same task can be retried after failure.
    const retry = await h.start(DEFAULT_OPTIONS);
    assert.equal(retry.ok, true);
    assert.equal(h.spawnCalls.length, 2);
    h.children[1].emit('close', 0, null);
    assert.equal(h.snapshot().task.status, 'succeeded');
  } finally {
    h.cleanup();
  }
});

test('spawn failures are surfaced as failed tasks without leaving a live run', async () => {
  const errorChild = new FakeChild(undefined);
  const h = createHarness({
    spawnImpl: () => errorChild,
  });
  try {
    await h.selectAudio();
    await h.controller.refreshEnvironment();
    const started = await h.start(DEFAULT_OPTIONS);
    assert.equal(started.ok, true);
    assert.equal(h.snapshot().task.status, 'starting');
    const error = new Error('spawn fake-python.exe ENOENT');
    error.code = 'ENOENT';
    errorChild.emit('error', error);
    const failed = h.snapshot().task;
    assert.equal(failed.status, 'failed');
    assert.match(failed.error, /找不到可执行文件/);
    assert.ok(h.logEvents.some((entry) => entry.stream === 'system' && entry.text.includes('启动失败')));
    const stop = await h.controller.stopTask();
    assert.equal(stop.ok, false);
    assert.equal(stop.code, 'NO_ACTIVE_TASK');
  } finally {
    errorChild.destroy();
    h.cleanup();
  }

  const throwHarness = createHarness({
    spawnImpl: () => {
      throw new Error('sync spawn failure');
    },
  });
  try {
    await throwHarness.selectAudio();
    await throwHarness.controller.refreshEnvironment();
    const started = await throwHarness.start(DEFAULT_OPTIONS);
    assert.equal(started.ok, true);
    assert.equal(started.state.task.status, 'failed');
    assert.match(started.state.task.error, /sync spawn failure/);
    assert.ok(throwHarness.logEvents.some((entry) => entry.text.includes('启动失败')));
  } finally {
    throwHarness.cleanup();
  }
});

test('stopTask marks stopping, terminates the process tree, and waits for close', async () => {
  const h = createHarness();
  try {
    await h.selectAudio();
    await h.controller.refreshEnvironment();
    assert.equal((await h.start(DEFAULT_OPTIONS)).ok, true);

    const noResultBeforeDone = await h.controller.openOutputDir();
    assert.equal(noResultBeforeDone.ok, false);
    assert.equal(noResultBeforeDone.code, 'NO_RESULT');

    const child = h.children[0];
    child.emit('spawn');
    child.stdout.write('2026-12-29 10:00:00 - whisperx.asr - INFO - Compute type not specified\n');
    await flush();
    assert.equal(h.snapshot().task.status, 'running');

    h.setNow(2000);
    const stopPromise = h.controller.stopTask();
    await flush();
    assert.equal(h.snapshot().task.status, 'stopping');
    assert.equal(h.snapshot().task.phase, null);
    assert.equal(h.killCalls.length, 1);
    assert.equal(h.killCalls[0].pid, 4000);
    assert.equal(h.killCalls[0].child, child);
    assert.ok(h.logEvents.some((entry) => entry.text.includes('正在停止任务')));

    const secondStop = h.controller.stopTask();
    child.emit('close', null, 'SIGTERM');
    const [firstResult, secondResult] = await Promise.all([stopPromise, secondStop]);
    assert.equal(firstResult.ok, true);
    assert.equal(secondResult.ok, true);

    const stopped = h.snapshot().task;
    assert.equal(stopped.status, 'stopped');
    assert.equal(stopped.exitCode, null);
    assert.equal(stopped.signal, 'SIGTERM');
    assert.equal(stopped.error, null);
    assert.equal(stopped.finishedAt, 2000);
    assert.ok(h.logEvents.some((entry) => entry.text.includes('输出文件可能不完整')));

    const openStopped = await h.controller.openOutputDir();
    assert.equal(openStopped.ok, true);
    assert.deepEqual(h.shellOpened, [h.audioDir]);

    const afterStop = await h.controller.stopTask();
    assert.equal(afterStop.ok, false);
    assert.equal(afterStop.code, 'NO_ACTIVE_TASK');
  } finally {
    h.cleanup();
  }
});

test('existing output files require explicit overwrite confirmation', async () => {
  const h = createHarness();
  try {
    await h.selectAudio();
    fs.writeFileSync(path.join(h.audioDir, 'demo audio.txt'), 'old transcript', 'utf8');
    await h.controller.refreshEnvironment();

    const conflict = await h.start(DEFAULT_OPTIONS);
    assert.equal(conflict.ok, false);
    assert.equal(conflict.code, 'OUTPUT_CONFLICT');
    assert.deepEqual(conflict.conflicts, ['demo audio.txt']);
    assert.equal(h.spawnCalls.length, 0);
    assert.equal(h.logsResetCount, 0);

    const confirmed = await h.start(DEFAULT_OPTIONS, { overwrite: true });
    assert.equal(confirmed.ok, true);
    assert.equal(h.spawnCalls.length, 1);
    h.children[0].emit('close', 0, null);
    assert.equal(h.snapshot().task.status, 'succeeded');
  } finally {
    h.cleanup();
  }
});

test('startTask validates IDs, options, file availability, environment and output writability', async () => {
  const h = createHarness();
  try {
    await h.selectAudio();

    const noEnv = await h.start(DEFAULT_OPTIONS);
    assert.equal(noEnv.ok, false);
    assert.equal(noEnv.code, 'ENVIRONMENT_NOT_READY');
    assert.equal(h.spawnCalls.length, 0);

    await h.controller.refreshEnvironment();
    const current = h.snapshot();
    const badAudioId = await h.controller.startTask({
      audioId: 'wrong',
      outputId: current.output.id,
      options: DEFAULT_OPTIONS,
    });
    assert.equal(badAudioId.code, 'STALE_SELECTION');

    const badOutputId = await h.controller.startTask({
      audioId: current.audio.id,
      outputId: 'wrong',
      options: DEFAULT_OPTIONS,
    });
    assert.equal(badOutputId.code, 'STALE_SELECTION');

    const badModel = await h.controller.startTask({
      audioId: current.audio.id,
      outputId: current.output.id,
      options: { model: 'evil' },
    });
    assert.equal(badModel.code, 'INVALID_OPTIONS');

    const badSpeakerRange = await h.controller.startTask({
      audioId: current.audio.id,
      outputId: current.output.id,
      options: { ...DEFAULT_OPTIONS, diarize: true, minSpeakers: 5, maxSpeakers: 2 },
    });
    assert.equal(badSpeakerRange.code, 'INVALID_OPTIONS');
    assert.equal(h.spawnCalls.length, 0);

    fs.rmSync(h.audioPath);
    const missingAudio = await h.start(DEFAULT_OPTIONS);
    assert.equal(missingAudio.ok, false);
    assert.equal(missingAudio.code, 'AUDIO_UNAVAILABLE');
    assert.equal(h.spawnCalls.length, 0);
  } finally {
    h.cleanup();
  }

  const outHarness = createHarness();
  try {
    await outHarness.selectAudio();
    const customOut = path.join(os.tmpdir(), `whisperx-gone-out-${process.pid}-${Date.now()}`);
    fs.mkdirSync(customOut, { recursive: true });
    const selected = await outHarness.selectOutputDir(customOut);
    assert.equal(selected.ok, true);
    fs.rmSync(customOut, { recursive: true, force: true });
    await outHarness.controller.refreshEnvironment();

    const result = await outHarness.start(DEFAULT_OPTIONS);
    assert.equal(result.ok, false);
    assert.equal(result.code, 'OUTPUT_UNWRITABLE');
    assert.equal(result.state.output, null);
    assert.match(result.state.outputError, /输出目录不可用/);
    assert.equal(outHarness.spawnCalls.length, 0);
  } finally {
    outHarness.cleanup();
  }
});

test('Python selection persists, rechecks and can be reset to auto detection', async () => {
  const h = createHarness();
  try {
    const customPython = path.join(h.projectRoot, 'custom-env', 'python.exe');
    fs.mkdirSync(path.dirname(customPython), { recursive: true });
    fs.writeFileSync(customPython, '', 'utf8');

    h.dialog.results.push({ canceled: false, filePaths: [customPython] });
    const chosen = await h.controller.choosePython();
    assert.equal(chosen.ok, true);
    assert.equal(chosen.state.settings.isCustom, true);
    assert.equal(chosen.state.settings.pythonPath, path.resolve(customPython));
    assert.equal(h.checkCalls.length, 1);
    assert.equal(h.checkCalls[0].pythonPath, path.resolve(customPython));
    assert.deepEqual(JSON.parse(fs.readFileSync(h.settingFilePath, 'utf8')), {
      version: 1,
      pythonPath: path.resolve(customPython),
      monitorEnabled: true,
      logDir: null,
      logLevel: 'info',
    });

    h.dialog.results.push({ canceled: false, filePaths: [h.audioDir] });
    const invalid = await h.controller.choosePython();
    assert.equal(invalid.ok, false);
    assert.equal(invalid.code, 'PYTHON_FILE_INVALID');
    assert.equal(h.checkCalls.length, 1);
    assert.equal(h.snapshot().settings.pythonPath, path.resolve(customPython));

    h.dialog.results.push({ canceled: true, filePaths: [] });
    const canceled = await h.controller.choosePython();
    assert.equal(canceled.ok, true);
    assert.equal(canceled.canceled, true);
    assert.equal(h.checkCalls.length, 1);

    const reset = await h.controller.resetPython();
    assert.equal(reset.ok, true);
    assert.equal(reset.state.settings.isCustom, false);
    assert.equal(reset.state.settings.pythonPath, h.fakePython);
    assert.equal(h.checkCalls.length, 2);
    assert.equal(h.checkCalls[1].pythonPath, h.fakePython);
    assert.deepEqual(JSON.parse(fs.readFileSync(h.settingFilePath, 'utf8')), {
      version: 1,
      pythonPath: null,
      monitorEnabled: true,
      logDir: null,
      logLevel: 'info',
    });
  } finally {
    h.cleanup();
  }
});

test('environment refresh emits checking then error/ok states and blocks start on failure', async () => {
  let mode = 'error';
  const h = createHarness({
    checkEnvironment: async ({ pythonPath }) => {
      if (mode === 'error') {
        return {
          ok: false,
          pythonPath,
          checkedAt: '2026-12-29T00:00:00.000Z',
          python: { ok: true, version: '3.10.22', error: null },
          whisperx: { ok: false, version: null, error: '无法导入 WhisperX CLI：boom' },
          ffmpeg: { ok: true, version: '8.1.1', error: null },
          message: '无法导入 WhisperX CLI：boom',
        };
      }
      return makeEnvironmentResult(pythonPath);
    },
  });
  try {
    await h.selectAudio();
    const pending = h.controller.refreshEnvironment();
    assert.equal(h.snapshot().environment.status, 'checking');
    await pending;
    assert.equal(h.snapshot().environment.status, 'error');
    assert.equal(h.snapshot().environment.whisperx.ok, false);

    const blocked = await h.start(DEFAULT_OPTIONS);
    assert.equal(blocked.ok, false);
    assert.equal(blocked.code, 'ENVIRONMENT_NOT_READY');
    assert.match(blocked.error, /无法导入 WhisperX CLI/);
    assert.equal(h.spawnCalls.length, 0);

    mode = 'ok';
    const checked = await h.controller.checkEnvironment();
    assert.equal(checked.ok, true);
    assert.equal(checked.state.environment.status, 'ok');
    assert.equal(checked.state.environment.ffmpeg.ok, true);
    assert.equal(h.reportErrors.length, 0);

    const statuses = h.stateEvents.map((event) => event.environment.status);
    assert.ok(statuses.includes('checking'));
    assert.ok(statuses.includes('error'));
    assert.ok(statuses.includes('ok'));
  } finally {
    h.cleanup();
  }
});

test('logs keep only the most recent 1000 lines and truncate oversized lines', async () => {
  const h = createHarness();
  try {
    await h.selectAudio();
    await h.controller.refreshEnvironment();
    assert.equal((await h.start(DEFAULT_OPTIONS)).ok, true);
    const child = h.children[0];
    child.emit('spawn');

    const manyLines = Array.from({ length: 1010 }, (_, index) => `line ${index}`).join('\n');
    child.stdout.write(`${manyLines}\n`);
    await flush();

    let logs = h.controller.getState().state.logs;
    assert.equal(logs.length, 1000);
    assert.equal(logs[0].text, 'line 10');
    assert.equal(logs[logs.length - 1].text, 'line 1009');

    child.stdout.write(`${'x'.repeat(5000)}\n`);
    await flush();
    logs = h.controller.getState().state.logs;
    assert.equal(logs.length, 1000);
    assert.equal(logs[logs.length - 1].text.length, 4000);
    assert.ok(logs[logs.length - 1].text.endsWith('…'));

    child.emit('close', 0, null);
    logs = h.controller.getState().state.logs;
    assert.equal(logs.length, 1000);
    assert.equal(logs[logs.length - 1].stream, 'system');
    assert.ok(logs[logs.length - 1].text.includes('转写完成'));
  } finally {
    h.cleanup();
  }
});

test('openOutputDir reports errors before any result exists', async () => {
  const h = createHarness();
  try {
    const result = await h.controller.openOutputDir();
    assert.equal(result.ok, false);
    assert.equal(result.code, 'NO_OUTPUT');
  } finally {
    h.cleanup();
  }
});
test('stopTask reports STOP_TIMEOUT when the child never exits', async () => {
  const h = createHarness({ stopTimeoutMs: 50 });
  try {
    await h.selectAudio();
    await h.controller.refreshEnvironment();
    assert.equal((await h.start(DEFAULT_OPTIONS)).ok, true);
    h.children[0].emit('spawn');
    await flush();

    const stop = await h.controller.stopTask();
    assert.equal(stop.ok, false);
    assert.equal(stop.code, 'STOP_TIMEOUT');
    assert.match(stop.error, /仍在停止中/);
    assert.equal(h.killCalls.length, 1);
    assert.equal(h.snapshot().task.status, 'stopping');

    // A late close still finalizes the task as stopped.
    h.children[0].emit('close', null, 'SIGTERM');
    await flush();
    assert.equal(h.snapshot().task.status, 'stopped');
  } finally {
    h.cleanup();
  }
});

test('abortTask force-kills the process tree without waiting (app quit path)', async () => {
  const h = createHarness();
  try {
    await h.selectAudio();
    await h.controller.refreshEnvironment();
    assert.equal((await h.start(DEFAULT_OPTIONS)).ok, true);
    h.children[0].emit('spawn');
    await flush();

    assert.equal(h.controller.abortTask(), true);
    assert.equal(h.forceKillCalls.length, 1);
    assert.equal(h.forceKillCalls[0].pid, h.children[0].pid);
    assert.equal(h.snapshot().task.status, 'stopping');

    h.children[0].emit('close', null, 'SIGKILL');
    await flush();
    assert.equal(h.snapshot().task.status, 'stopped');
    assert.equal(h.controller.abortTask(), false);
  } finally {
    h.cleanup();
  }
});

test('checkWritableDirectory verifies writability with a create-and-delete probe', () => {
  const ops = [];
  const okFs = {
    statSync: () => ({ isDirectory: () => true }),
    openSync: (probePath, flags) => {
      ops.push(['open', probePath, flags]);
      return 7;
    },
    closeSync: (fd) => ops.push(['close', fd]),
    unlinkSync: (probePath) => ops.push(['unlink', probePath]),
  };
  const writable = checkWritableDirectory('C:\\some\\dir', okFs);
  assert.equal(writable.ok, true);
  assert.deepEqual(ops.map((op) => op[0]), ['open', 'close', 'unlink']);
  assert.ok(ops[0][1].startsWith('C:\\some\\dir\\.whisperx-write-probe-'));
  assert.equal(ops[0][2], 'wx');
  assert.equal(ops[2][1], ops[0][1]);

  const deniedFs = {
    statSync: okFs.statSync,
    openSync: () => {
      const error = new Error('denied');
      error.code = 'EACCES';
      throw error;
    },
  };
  const denied = checkWritableDirectory('C:\\some\\dir', deniedFs);
  assert.equal(denied.ok, false);
  assert.equal(denied.code, 'NOT_WRITABLE');
});

test('live transcript lines stream for TXT formats, stay in logs, and reset with tasks', async () => {
  const h = createHarness();
  try {
    await h.selectAudio();
    await h.controller.refreshEnvironment();
    assert.equal(h.snapshot().task.outputText, null);

    assert.equal((await h.start({ ...DEFAULT_OPTIONS, outputFormat: 'txt' })).ok, true);
    const child = h.children[0];
    child.emit('spawn');
    child.stdout.write('2026-12-29 10:00:00 - whisperx.asr - INFO - Compute type not specified\n');
    child.stdout.write(
      '2026-12-29 10:00:01 - whisperx.transcribe - INFO - Performing transcription...\n'
    );
    child.stdout.write('Transcript: [0.00 --> 1.50] 第一段\n');
    await flush();

    let task = h.snapshot().task;
    assert.equal(task.outputText.available, true);
    assert.equal(task.outputText.source, 'live');
    assert.equal(task.outputText.complete, false);
    assert.equal(task.outputText.path, path.join(h.audioDir, 'demo audio.txt'));
    assert.equal(task.outputText.text, '第一段');
    assert.equal(task.outputText.lineCount, 1);
    assert.equal(task.outputText.sizeBytes, null);
    assert.equal(task.outputText.truncated, false);
    assert.equal(task.outputText.error, null);
    assert.ok(
      h.logEvents.some(
        (entry) => entry.stream === 'stdout' && entry.text.includes('Transcript: [0.00 --> 1.50] 第一段')
      )
    );
    assert.ok(
      h.logger.calls.some(
        (call) =>
          call.level === 'info' &&
          call.scope === 'cli' &&
          call.message === 'Transcript: [0.00 --> 1.50] 第一段'
      )
    );

    child.stdout.write(
      '2026-12-29 10:00:02 - whisperx.asr - INFO - Transcript: [1.50 --> 3.00] second [tag]\n'
    );
    await flush();
    task = h.snapshot().task;
    assert.equal(task.outputText.text, '第一段\nsecond [tag]');
    assert.equal(task.outputText.lineCount, 2);

    h.setNow(2500);
    child.emit('close', 1, null);
    const failed = h.snapshot().task;
    assert.equal(failed.status, 'failed');
    assert.equal(failed.outputText.source, 'live');
    assert.equal(failed.outputText.complete, false);
    assert.equal(failed.outputText.text, '第一段\nsecond [tag]');
    assert.ok(
      h.logger.calls.some(
        (call) => call.level === 'error' && call.scope === 'task' && call.message.includes('退出码 1')
      )
    );

    // A new task clears the previous partial text immediately.
    assert.equal((await h.start({ ...DEFAULT_OPTIONS, outputFormat: 'all' })).ok, true);
    assert.equal(h.snapshot().task.outputText, null);
    const second = h.children[1];
    second.emit('spawn');
    second.stdout.write('Transcript: [0.0 --> 1.0] all format\n');
    await flush();
    assert.equal(h.snapshot().task.outputText.source, 'live');
    assert.equal(h.snapshot().task.outputText.text, 'all format');

    const stopping = h.controller.stopTask();
    await flush();
    assert.ok(
      h.logger.calls.some(
        (call) =>
          call.level === 'warn' && call.scope === 'task' && call.message.includes('正在停止任务')
      )
    );
    second.emit('close', null, 'SIGTERM');
    await stopping;
    const stopped = h.snapshot().task;
    assert.equal(stopped.status, 'stopped');
    assert.equal(stopped.outputText.source, 'live');
    assert.equal(stopped.outputText.complete, false);
    assert.equal(stopped.outputText.text, 'all format');
    assert.ok(
      h.logger.calls.some(
        (call) => call.level === 'warn' && call.scope === 'task' && call.message.includes('任务已停止')
      )
    );

    // Non-TXT formats never accumulate live text, though the raw line stays in logs.
    assert.equal((await h.start({ ...DEFAULT_OPTIONS, outputFormat: 'srt' })).ok, true);
    const third = h.children[2];
    third.emit('spawn');
    third.stdout.write('Transcript: [0.0 --> 1.0] ignored\n');
    await flush();
    assert.equal(h.snapshot().task.outputText, null);
    assert.ok(h.logEvents.some((entry) => entry.text.includes('Transcript: [0.0 --> 1.0] ignored')));
    third.emit('close', 1, null);
    assert.equal(h.snapshot().task.outputText, null);
  } finally {
    h.cleanup();
  }
});

test('successful TXT finalization replaces live text with normalized file content', async () => {
  const h = createHarness();
  try {
    await h.selectAudio();
    await h.controller.refreshEnvironment();
    assert.equal((await h.start({ ...DEFAULT_OPTIONS, outputFormat: 'txt' })).ok, true);
    const child = h.children[0];
    child.emit('spawn');
    child.stdout.write('Transcript: [0.0 --> 1.0] live only\n');
    await flush();
    assert.equal(h.snapshot().task.outputText.source, 'live');

    const raw = Buffer.from('\uFEFF第一段\r\n第二段\r\n', 'utf8');
    fs.writeFileSync(path.join(h.audioDir, 'demo audio.txt'), raw);
    child.emit('close', 0, null);

    const finished = h.snapshot().task;
    assert.equal(finished.status, 'succeeded');
    assert.equal(finished.outputText.available, true);
    assert.equal(finished.outputText.source, 'file');
    assert.equal(finished.outputText.complete, true);
    assert.equal(finished.outputText.path, path.join(h.audioDir, 'demo audio.txt'));
    assert.equal(finished.outputText.text, '第一段\n第二段\n');
    assert.equal(finished.outputText.lineCount, 2);
    assert.equal(finished.outputText.sizeBytes, raw.length);
    assert.equal(finished.outputText.truncated, false);
    assert.equal(finished.outputText.error, null);
    assert.ok(
      h.logger.calls.some(
        (call) =>
          call.level === 'info' &&
          call.scope === 'task' &&
          call.message.includes('转写完成（退出码 0）')
      )
    );
  } finally {
    h.cleanup();
  }
});

test('TXT finalization reports missing, non-file, empty, and truncated outputs', async () => {
  const h = createHarness();
  try {
    await h.selectAudio();
    await h.controller.refreshEnvironment();
    const txtPath = path.join(h.audioDir, 'demo audio.txt');
    const options = { ...DEFAULT_OPTIONS, outputFormat: 'txt' };

    // Missing file: live text is discarded and a clear error is returned.
    assert.equal((await h.start(options, { overwrite: true })).ok, true);
    let child = h.children[0];
    child.emit('spawn');
    child.stdout.write('Transcript: [0.0 --> 1.0] live partial\n');
    await flush();
    assert.equal(h.snapshot().task.outputText.source, 'live');
    child.emit('close', 0, null);
    let task = h.snapshot().task;
    assert.equal(task.status, 'succeeded');
    assert.equal(task.outputText.available, false);
    assert.equal(task.outputText.source, 'file');
    assert.equal(task.outputText.complete, true);
    assert.equal(task.outputText.path, txtPath);
    assert.equal(task.outputText.text, '');
    assert.equal(task.outputText.lineCount, 0);
    assert.equal(task.outputText.sizeBytes, null);
    assert.equal(task.outputText.truncated, false);
    assert.match(task.outputText.error, /未找到 TXT 输出文件/);
    assert.ok(task.outputText.error.includes(txtPath));

    // Empty file is a valid successful result.
    assert.equal((await h.start(options, { overwrite: true })).ok, true);
    child = h.children[1];
    fs.writeFileSync(txtPath, '');
    child.emit('close', 0, null);
    task = h.snapshot().task;
    assert.equal(task.outputText.available, true);
    assert.equal(task.outputText.text, '');
    assert.equal(task.outputText.lineCount, 0);
    assert.equal(task.outputText.sizeBytes, 0);
    assert.equal(task.outputText.truncated, false);
    assert.equal(task.outputText.error, null);

    // A directory at the TXT path is not accepted as a regular file.
    assert.equal((await h.start(options, { overwrite: true })).ok, true);
    child = h.children[2];
    fs.rmSync(txtPath, { force: true });
    fs.mkdirSync(txtPath);
    child.emit('close', 0, null);
    task = h.snapshot().task;
    assert.equal(task.outputText.available, false);
    assert.match(task.outputText.error, /不是普通文件/);
    fs.rmdirSync(txtPath);

    // Files over 2 MiB are read only up to the cap and trimmed to a UTF-8 boundary.
    assert.equal((await h.start(options, { overwrite: true })).ok, true);
    child = h.children[3];
    const max = LIMITS.outputTextMaxBytes;
    const large = Buffer.concat([Buffer.alloc(max - 1, 0x61), Buffer.from('你好', 'utf8')]);
    fs.writeFileSync(txtPath, large);
    child.emit('close', 0, null);
    task = h.snapshot().task;
    assert.equal(task.outputText.available, true);
    assert.equal(task.outputText.source, 'file');
    assert.equal(task.outputText.complete, true);
    assert.equal(task.outputText.truncated, true);
    assert.equal(task.outputText.sizeBytes, large.length);
    assert.equal(task.outputText.text, 'a'.repeat(max - 1));
    assert.equal(task.outputText.text.includes('\uFFFD'), false);
    assert.equal(task.outputText.lineCount, 1);
    assert.equal(task.outputText.error, null);
  } finally {
    h.cleanup();
  }
});

test('setLogLevel validates, persists, reconfigures immediately, and works while running', async () => {
  const h = createHarness();
  try {
    const invalid = h.controller.setLogLevel('verbose');
    assert.equal(invalid.ok, false);
    assert.equal(invalid.code, 'INVALID_REQUEST');
    assert.equal(invalid.error, '日志级别无效。');
    assert.equal(h.snapshot().settings.logLevel, 'info');
    assert.equal(h.logger.configured.length, 1);

    const warn = h.controller.setLogLevel('warn');
    assert.equal(warn.ok, true);
    assert.equal(h.snapshot().settings.logLevel, 'warn');
    assert.equal(JSON.parse(fs.readFileSync(h.settingFilePath, 'utf8')).logLevel, 'warn');
    assert.deepEqual(h.logger.configured[h.logger.configured.length - 1], {
      dir: h.defaultLogDir,
      level: 'warn',
    });
    assert.ok(
      h.logger.calls.some(
        (call) =>
          call.level === 'info' &&
          call.scope === 'settings' &&
          call.message === '日志级别已更改：warn'
      )
    );

    await h.selectAudio();
    await h.controller.refreshEnvironment();
    assert.equal((await h.start(DEFAULT_OPTIONS)).ok, true);
    h.children[0].emit('spawn');
    await flush();

    const debug = h.controller.setLogLevel('debug');
    assert.equal(debug.ok, true);
    assert.equal(h.snapshot().settings.logLevel, 'debug');
    assert.deepEqual(h.logger.configured[h.logger.configured.length - 1], {
      dir: h.defaultLogDir,
      level: 'debug',
    });
    h.children[0].emit('close', 0, null);
  } finally {
    h.cleanup();
  }
});

test('chooseLogDir validates and persists, cancel keeps state, reset restores default while running', async () => {
  const h = createHarness();
  try {
    const customDir = path.join(h.userDataDir, 'custom-logs', 'nested');
    h.dialog.results.push({ canceled: false, filePaths: [customDir] });
    const chosen = await h.controller.chooseLogDir();
    assert.equal(chosen.ok, true);
    assert.equal(fs.statSync(customDir).isDirectory(), true);
    assert.equal(chosen.state.settings.logDir, path.normalize(customDir));
    assert.equal(chosen.state.settings.logDirIsDefault, false);
    assert.equal(path.dirname(chosen.state.settings.logFileToday), path.normalize(customDir));
    assert.equal(
      path.basename(chosen.state.settings.logFileToday),
      `${formatLogDate(new Date(1000))}.log`
    );
    assert.equal(h.dialog.calls[0][0].title, '选择日志目录');
    assert.equal(h.dialog.calls[0][0].defaultPath, h.defaultLogDir);
    assert.deepEqual(h.logger.configured[h.logger.configured.length - 1], {
      dir: path.normalize(customDir),
      level: 'info',
    });
    let raw = JSON.parse(fs.readFileSync(h.settingFilePath, 'utf8'));
    assert.equal(raw.logDir, path.normalize(customDir));
    assert.ok(
      h.logger.calls.some(
        (call) =>
          call.level === 'info' &&
          call.scope === 'settings' &&
          call.message.includes('日志目录已更改')
      )
    );

    h.dialog.results.push({ canceled: true, filePaths: [] });
    const canceled = await h.controller.chooseLogDir();
    assert.equal(canceled.ok, true);
    assert.equal(canceled.canceled, true);
    assert.equal(canceled.state.settings.logDir, path.normalize(customDir));
    assert.equal(h.dialog.calls[1][0].defaultPath, path.normalize(customDir));

    h.dialog.results.push({ canceled: false, filePaths: [h.audioPath] });
    const rejected = await h.controller.chooseLogDir();
    assert.equal(rejected.ok, false);
    assert.equal(rejected.code, 'LOG_DIR_UNWRITABLE');
    assert.match(rejected.error, /所选日志目录不可用/);
    assert.equal(h.snapshot().settings.logDir, path.normalize(customDir));
    assert.equal(JSON.parse(fs.readFileSync(h.settingFilePath, 'utf8')).logDir, path.normalize(customDir));

    await h.selectAudio();
    await h.controller.refreshEnvironment();
    assert.equal((await h.start(DEFAULT_OPTIONS)).ok, true);
    h.children[0].emit('spawn');
    await flush();

    const reset = h.controller.resetLogDir();
    assert.equal(reset.ok, true);
    assert.equal(reset.state.settings.logDir, h.defaultLogDir);
    assert.equal(reset.state.settings.logDirIsDefault, true);
    assert.deepEqual(h.logger.configured[h.logger.configured.length - 1], {
      dir: h.defaultLogDir,
      level: 'info',
    });
    raw = JSON.parse(fs.readFileSync(h.settingFilePath, 'utf8'));
    assert.equal(raw.logDir, null);
    h.children[0].emit('close', 0, null);
  } finally {
    h.cleanup();
  }
});

test('controller emits loggingError only when logger status changes', () => {
  const h = createHarness();
  try {
    const before = h.stateEvents.length;
    h.logger.setStatusError('disk full');
    assert.equal(h.snapshot().settings.loggingError, 'disk full');
    assert.equal(h.stateEvents.length, before + 1);
    assert.equal(
      h.logger.calls.some((call) => call.message.includes('disk full')),
      false
    );

    h.logger.setStatusError('disk full');
    assert.equal(h.stateEvents.length, before + 1);

    h.logger.setStatusError('permission denied');
    assert.equal(h.snapshot().settings.loggingError, 'permission denied');
    assert.equal(h.stateEvents.length, before + 2);

    h.logger.setStatusError(null);
    assert.equal(h.snapshot().settings.loggingError, null);
    assert.equal(h.stateEvents.length, before + 3);
  } finally {
    h.cleanup();
  }
});

test('controller maps task, CLI, stderr, phase, progress, env and settings events to file levels', async () => {
  const h = createHarness();
  try {
    await h.selectAudio();
    await h.controller.refreshEnvironment();
    assert.ok(
      h.logger.calls.some(
        (call) =>
          call.level === 'info' &&
          call.scope === 'env' &&
          call.message.includes('环境检查通过')
      )
    );

    h.logger.calls.length = 0;
    assert.equal((await h.start(DEFAULT_OPTIONS)).ok, true);
    assert.ok(
      h.logger.calls.some(
        (call) => call.level === 'info' && call.scope === 'task' && call.message.includes('开始转写')
      )
    );
    assert.ok(
      h.logger.calls.some(
        (call) => call.level === 'info' && call.scope === 'task' && call.message.includes('执行命令')
      )
    );

    const child = h.children[0];
    child.emit('spawn');
    child.stdout.write('2026-12-29 10:00:00 - whisperx.asr - INFO - Compute type not specified\n');
    await flush();
    child.stdout.write(
      '2026-12-29 10:00:01 - whisperx.transcribe - INFO - Performing transcription...\n'
    );
    await flush();
    assert.ok(
      h.logger.calls.some(
        (call) =>
          call.level === 'debug' &&
          call.scope === 'task' &&
          call.message.includes('任务阶段：transcribing')
      )
    );
    assert.ok(
      h.logger.calls.some(
        (call) =>
          call.level === 'info' &&
          call.scope === 'cli' &&
          call.message.includes('Performing transcription')
      )
    );

    child.stdout.write('plain stdout line\n');
    child.stderr.write('plain stderr line\n');
    await flush();
    assert.ok(
      h.logger.calls.some(
        (call) =>
          call.level === 'info' && call.scope === 'cli' && call.message === 'plain stdout line'
      )
    );
    assert.ok(
      h.logger.calls.some(
        (call) =>
          call.level === 'warn' && call.scope === 'cli' && call.message === 'plain stderr line'
      )
    );

    const callsBeforeProgress = h.logger.calls.length;
    child.stdout.write('Progress: 42.50%...\n');
    await flush();
    assert.equal(
      h.logger.calls.some((call) => call.message.includes('Progress:')),
      false
    );
    assert.equal(h.logger.calls.length, callsBeforeProgress);

    fs.writeFileSync(path.join(h.audioDir, 'demo audio.txt'), 'final', 'utf8');
    child.emit('close', 0, null);
    assert.ok(
      h.logger.calls.some(
        (call) =>
          call.level === 'info' &&
          call.scope === 'task' &&
          call.message.includes('转写完成（退出码 0）')
      )
    );

    h.logger.calls.length = 0;
    const error = new Error('unexpected boom');
    h.controller.reportError(error);
    assert.equal(h.reportErrors.includes(error), true);
    assert.ok(
      h.logger.calls.some(
        (call) =>
          call.level === 'error' &&
          call.scope === 'app' &&
          call.message.includes('unexpected boom')
      )
    );

    h.logger.calls.length = 0;
    assert.equal(h.controller.setLogLevel('warn').ok, true);
    assert.ok(
      h.logger.calls.some(
        (call) => call.level === 'info' && call.scope === 'settings'
      )
    );
    assert.equal((await h.controller.setMonitorEnabled(false)).ok, true);
    assert.ok(
      h.logger.calls.some(
        (call) =>
          call.level === 'info' &&
          call.scope === 'settings' &&
          call.message.includes('监控浮框')
      )
    );

    h.controller.runDiagnosticsFn = async () => ({
      items: [
        { id: 'a', status: 'ok' },
        { id: 'b', status: 'warn' },
        { id: 'c', status: 'fail' },
      ],
    });
    h.logger.calls.length = 0;
    const diagnostics = await h.controller.runDiagnostics();
    assert.equal(diagnostics.ok, true);
    assert.ok(
      h.logger.calls.some(
        (call) => call.level === 'info' && call.scope === 'env' && call.message === '开始一键诊断。'
      )
    );
    assert.ok(
      h.logger.calls.some(
        (call) =>
          call.level === 'info' &&
          call.scope === 'env' &&
          call.message.includes('一键诊断完成：通过 1，警告 1，失败 1，跳过 0')
      )
    );
  } finally {
    h.cleanup();
  }
});
