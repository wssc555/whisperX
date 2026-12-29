'use strict';

/**
 * Electron smoke test: real renderer + preload + IPC + AppController with
 * injected native-dialog / ffmpeg-environment / child-process fakes.
 * Run with: npm run test:e2e
 */

const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const assert = require('node:assert/strict');
const { app, BrowserWindow, ipcMain } = require('electron');

const { AppController } = require('../main/controller');
const { AppLogger } = require('../main/logger');

// Headless/remote Windows sessions may not have a usable GPU compositor.
app.disableHardwareAcceleration();

const TEST_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'whisperx-e2e-'));
const AUDIO_DIR = path.join(TEST_ROOT, 'audio');
const AUDIO_PATH = path.join(AUDIO_DIR, 'demo audio.wav');
const CUSTOM_OUT_DIR = path.join(TEST_ROOT, 'custom-out');
const CUSTOM_LOG_DIR = path.join(TEST_ROOT, 'custom-logs');
const LOG_DIR = path.join(TEST_ROOT, 'logs');
const FAKE_PYTHON = path.join(TEST_ROOT, 'fake-python.exe');
const RENDERER_INDEX = path.join(__dirname, '..', 'renderer', 'index.html');
const PRELOAD_PATH = path.join(__dirname, '..', 'preload.js');

fs.mkdirSync(AUDIO_DIR, { recursive: true });
fs.mkdirSync(CUSTOM_OUT_DIR, { recursive: true });
fs.writeFileSync(AUDIO_PATH, 'fake-audio-bytes', 'utf8');
fs.writeFileSync(FAKE_PYTHON, '', 'utf8');

let win = null;
let controller = null;
let logger = null;
let scenario = 'success';
let spawnCount = 0;
let spawnArgsLog = [];
const openedPaths = [];
const mainErrors = [];
const consoleErrors = [];

class FakeChild extends EventEmitter {
  constructor(pid) {
    super();
    this.pid = pid;
    this.stdout = new PassThrough();
    this.stderr = new PassThrough();
    this.finished = false;
  }

  kill() {
    return true;
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makeEnvironmentResult(pythonPath) {
  return {
    ok: true,
    pythonPath,
    checkedAt: '2026-12-29T00:00:00.000Z',
    python: { ok: true, version: '3.10.22', error: null },
    whisperx: { ok: true, version: '3.8.7rc1', error: null },
    ffmpeg: { ok: true, version: '8.1.1', error: null },
    message: '本地环境已就绪。',
  };
}

function scheduleChild(child, mode) {
  setTimeout(() => {
    if (child.finished) return;
    child.emit('spawn');
    child.stdout.write(
      '2026-12-29 10:00:00 - whisperx.asr - INFO - Compute type not specified, defaulting to float32 for device cpu\n'
    );

    setTimeout(() => {
      if (child.finished) return;
      child.stdout.write(
        '2026-12-29 10:00:01 - whisperx.transcribe - INFO - Performing transcription...\n'
      );
      if (mode !== 'fail') {
        child.stdout.write('Transcript: [0.00 --> 1.50] 实时段落一\n');
        child.stdout.write('Transcript: [1.50 --> 3.00] 实时段落二\n');
      }

      if (mode === 'long') {
        setTimeout(() => {
          if (child.finished) return;
          child.stdout.write(
            '2026-12-29 10:00:02 - whisperx.asr - INFO - Detected language: zh (0.99) in first 30s of audio\n'
          );
        }, 120);
        return;
      }

      if (mode === 'fail') {
        setTimeout(() => {
          if (child.finished) return;
          child.stderr.write('Traceback (most recent call last):\n');
          child.stderr.write(
            '2026-12-29 10:00:02 - whisperx.transcribe - ERROR - RuntimeError: boom from fake CLI\n'
          );
          setTimeout(() => {
            if (child.finished) return;
            child.finished = true;
            child.emit('close', 1, null);
          }, 80);
        }, 180);
        return;
      }

      setTimeout(() => {
        if (child.finished) return;
        child.stdout.write(
          '2026-12-29 10:00:02 - whisperx.transcribe - INFO - Performing alignment...\n'
        );
        setTimeout(() => {
          if (child.finished) return;
          fs.writeFileSync(
            path.join(AUDIO_DIR, 'demo audio.txt'),
            '最终 TXT 内容\n第二行\n',
            'utf8'
          );
          fs.writeFileSync(
            path.join(AUDIO_DIR, 'demo audio.srt'),
            '1\n00:00:00,000 --> 00:00:01,000\nhello world\n',
            'utf8'
          );
          child.finished = true;
          child.emit('close', 0, null);
        }, 220);
      }, 200);
    }, 130);
  }, 40);
}

const dialogStub = {
  async showOpenDialog(...args) {
    const options = args.length > 1 ? args[1] : args[0];
    if (options.title === '选择音频文件') {
      return { canceled: false, filePaths: [AUDIO_PATH] };
    }
    if (options.title === '选择输出目录') {
      return { canceled: false, filePaths: [CUSTOM_OUT_DIR] };
    }
    if (options.title === '选择日志目录') {
      return { canceled: false, filePaths: [CUSTOM_LOG_DIR] };
    }
    if (options.title === '选择 Python 解释器') {
      return { canceled: false, filePaths: [FAKE_PYTHON] };
    }
    throw new Error(`Unexpected dialog: ${options.title}`);
  },
};

const shellStub = {
  async openPath(target) {
    openedPaths.push(target);
    return '';
  },
};

function sendToWindow(channel, payload) {
  if (!win || win.isDestroyed() || !win.webContents || win.webContents.isDestroyed()) return;
  if (arguments.length >= 2) win.webContents.send(channel, payload);
  else win.webContents.send(channel);
}

function registerIpcHandlers() {
  const handle = (channel, handler) => {
    ipcMain.handle(channel, async (event, ...args) => {
      if (!win || win.isDestroyed() || event.sender !== win.webContents) {
        throw new Error('Unauthorized IPC sender');
      }
      try {
        return await handler(...args);
      } catch (error) {
        return { ok: false, code: 'INTERNAL_ERROR', error: `操作失败：${error.message}` };
      }
    });
  };

  handle('app:get-state', () => controller.getState());
  handle('app:select-audio', () => controller.selectAudio());
  handle('app:select-output-dir', () => controller.selectOutputDir());
  handle('app:reset-output-dir', () => controller.resetOutputDir());
  handle('app:choose-python', () => controller.choosePython());
  handle('app:reset-python', () => controller.resetPython());
  handle('app:check-environment', () => controller.checkEnvironment());
  handle('app:set-monitor-enabled', (enabled) => controller.setMonitorEnabled(enabled));
  handle('app:run-diagnostics', () => controller.runDiagnostics());
  handle('app:choose-log-dir', () => controller.chooseLogDir());
  handle('app:reset-log-dir', () => controller.resetLogDir());
  handle('app:set-log-level', (level) => controller.setLogLevel(level));
  handle('app:start-task', (payload) => controller.startTask(payload));
  handle('app:stop-task', () => controller.stopTask());
  handle('app:open-output-dir', () => controller.openOutputDir());
}

function createController() {
  logger = new AppLogger({ dir: LOG_DIR, level: 'info' });
  controller = new AppController({
    projectRoot: path.resolve(__dirname, '..', '..'),
    userDataDir: path.join(TEST_ROOT, 'user-data'),
    dialog: dialogStub,
    shell: shellStub,
    logger,
    defaultLogDir: LOG_DIR,
    getWindow: () => win,
    broadcast: {
      state: (snapshot) => sendToWindow('ui:state', snapshot),
      log: (entry) => sendToWindow('ui:log', entry),
      logsReset: () => sendToWindow('ui:logs-reset'),
    },
    platform: process.platform,
    fs,
    env: process.env,
    resolvePython: ({ customPath }) =>
      customPath
        ? { path: customPath, source: 'custom', found: true }
        : { path: FAKE_PYTHON, source: 'auto', found: true },
    checkEnvironment: async ({ pythonPath }) => makeEnvironmentResult(pythonPath),
    spawnImpl: (command, args) => {
      spawnCount += 1;
      const child = new FakeChild(7000 + spawnCount);
      spawnArgsLog.push({ command, args });
      scheduleChild(child, scenario);
      scenario = 'success';
      return child;
    },
    killProcessTree: (_pid, child) => {
      setTimeout(() => {
        if (child.finished) return;
        child.finished = true;
        child.emit('close', null, 'SIGTERM');
      }, 100);
    },
    forceKillProcessTree: () => {},
    reportError: (error) => {
      mainErrors.push(error);
    },
  });
}

function createWindow() {
  win = new BrowserWindow({
    width: 1100,
    height: 930,
    show: true,
    backgroundColor: '#f2eee6',
    webPreferences: {
      preload: PRELOAD_PATH,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  win.webContents.on('preload-error', (_event, preloadPath, error) => {
    consoleErrors.push(`preload-error ${preloadPath}: ${error && error.message}`);
  });
  win.webContents.on('console-message', (_event, ...args) => {
    let level;
    let message;
    if (args.length === 1 && args[0] && typeof args[0] === 'object') {
      level = args[0].level;
      message = args[0].message;
    } else {
      level = args[0];
      message = args[1];
    }
    if (level === 'error' || level === 3) consoleErrors.push(String(message));
  });
  win.webContents.on('render-process-gone', (_event, details) => {
    consoleErrors.push(`render-process-gone: ${JSON.stringify(details)}`);
  });

  return win.loadFile(RENDERER_INDEX);
}

async function evaluate(expression) {
  return win.webContents.executeJavaScript(expression, true);
}

async function waitFor(label, expression, timeoutMs = 7000) {
  const started = Date.now();
  let lastError = null;
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await evaluate(expression);
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(25);
  }
  throw new Error(
    `Timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ''}`
  );
}

function readUi() {
  return evaluate(`(() => {
    const byId = (id) => document.getElementById(id);
    return {
      envSummary: byId('env-summary').textContent,
      envDetail: byId('env-detail').textContent,
      envStatus: byId('env-banner').dataset.status,
      languageOptions: byId('opt-language').options.length,
      modelValue: byId('opt-model').value,
      modelOptions: Array.from(byId('opt-model').options).map((option) => option.value),
      modelHint: byId('model-hint').textContent,
      modelHintHidden: byId('model-hint').hidden,
      deviceValue: byId('opt-device').value,
      formatValue: byId('opt-format').value,
      audioEmptyHidden: byId('audio-empty').hidden,
      audioSelectedHidden: byId('audio-selected').hidden,
      audioName: byId('audio-name').textContent,
      audioDir: byId('audio-dir').textContent,
      audioFullPath: byId('audio-full-path').textContent,
      outputPath: byId('output-path-text').textContent,
      outputBadge: byId('output-badge').textContent,
      outputBadgeHidden: byId('output-badge').hidden,
      outputErrorHidden: byId('output-error').hidden,
      speakerSettingsHidden: byId('speaker-settings').hidden,
      speakerErrorHidden: byId('speaker-error').hidden,
      speakerError: byId('speaker-error').textContent,
      startDisabled: byId('btn-start').disabled,
      startHidden: byId('btn-start').hidden,
      startLabel: byId('btn-start-label').textContent,
      startHint: byId('start-hint').textContent,
      stopDisabled: byId('btn-stop').disabled,
      stopHidden: byId('btn-stop').hidden,
      stopLabel: byId('btn-stop-label').textContent,
      statusLabel: byId('status-label').textContent,
      statusTone: byId('status-pill').dataset.tone,
      progressHidden: byId('progress').hidden,
      progressHasValue: byId('progress').hasAttribute('aria-valuenow'),
      resultHidden: byId('result-banner').hidden,
      resultTone: byId('result-banner').dataset.tone,
      resultTitle: byId('result-title').textContent,
      resultMessage: byId('result-message').textContent,
      resultFiles: Array.from(byId('result-files').querySelectorAll('.file-chip')).map((el) => el.textContent),
      resultOutputHidden: byId('result-output').hidden,
      resultOutputPath: byId('result-output-path').textContent,
      openOutputHidden: byId('btn-open-output').hidden,
      openOutputDisabled: byId('btn-open-output').disabled,
      logCount: byId('log-count').textContent,
      logLineCount: byId('log-lines').childElementCount,
      logText: byId('log-lines').textContent,
      logEmptyHidden: byId('log-empty').hidden,
      parsedOutputHidden: byId('parsed-output-section').hidden,
      parsedOutputMeta: byId('parsed-output-meta').textContent,
      parsedOutputText: byId('parsed-output-text').textContent,
      parsedOutputTextHidden: byId('parsed-output-text').hidden,
      parsedOutputEmpty: byId('parsed-output-empty').textContent,
      parsedOutputEmptyHidden: byId('parsed-output-empty').hidden,
      modelDisabled: byId('opt-model').disabled,
      changeAudioDisabled: byId('btn-change-audio').disabled,
      selectOutputDisabled: byId('btn-select-output').disabled,
      settingsDisabled: byId('btn-open-settings').disabled,
      conflictOpen: byId('conflict-dialog').open,
      conflictItems: Array.from(byId('conflict-list').children).map((li) => li.textContent),
      settingsOpen: byId('settings-dialog').open,
      settingsEnvPill: byId('settings-env-pill').textContent,
      pythonPath: byId('settings-python-path').textContent,
      pythonSource: byId('settings-python-source').textContent,
      logDir: byId('settings-log-dir').textContent,
      logDirBadge: byId('settings-log-dir-badge').textContent,
      logDirBadgeHidden: byId('settings-log-dir-badge').hidden,
      logFile: byId('settings-log-file').textContent,
      logLevel: byId('opt-log-level').value,
      logResetHidden: byId('btn-reset-log-dir').hidden,
      logWriteErrorHidden: byId('log-write-error').hidden,
      logSettingsErrorHidden: byId('log-settings-error').hidden,
      envCheckPython: byId('env-check-python').dataset.state,
      envCheckWhisperx: byId('env-check-whisperx').dataset.state,
      envCheckFfmpeg: byId('env-check-ffmpeg').dataset.state,
    };
  })()`);
}

async function click(id) {
  await evaluate(`(() => { document.getElementById(${JSON.stringify(id)}).click(); return true; })()`);
}

async function runSmoke() {
  await createWindow();
  await waitFor(
    'environment ready banner',
    `document.getElementById('env-summary').textContent === '本地环境已就绪'`
  );

  // 1. Initial state, catalog and browser security boundary.
  let ui = await readUi();
  assert.equal(ui.envStatus, 'ok');
  assert.match(ui.envDetail, /Python 3\.10\.22/);
  assert.match(ui.envDetail, /WhisperX 3\.8\.7rc1/);
  assert.match(ui.envDetail, /ffmpeg 8\.1\.1/);
  assert.equal(ui.languageOptions, 101);
  assert.equal(ui.modelValue, 'small');
  assert.equal(ui.modelOptions[0], 'auto');
  assert.equal(ui.modelHint, '显存占用约 2 GB（估算）');
  assert.equal(ui.modelHintHidden, false);
  assert.equal(ui.deviceValue, 'auto');
  assert.equal(ui.formatValue, 'all');
  assert.equal(ui.parsedOutputHidden, false);
  assert.equal(ui.parsedOutputTextHidden, true);
  assert.equal(ui.parsedOutputMeta, '');
  assert.equal(ui.parsedOutputEmpty, '转写完成后，解析文本会自动显示在这里。');
  assert.equal(ui.audioSelectedHidden, true);
  assert.equal(ui.audioEmptyHidden, false);
  assert.equal(ui.startDisabled, true);
  assert.match(ui.startHint, /请先选择音频文件/);
  assert.equal(ui.stopHidden, true);
  assert.equal(ui.progressHidden, true);
  assert.equal(ui.resultHidden, true);
  assert.equal(ui.conflictOpen, false);
  assert.equal(ui.settingsOpen, false);

  // Model select offers an auto option and shows a VRAM hint for manual models.
  await evaluate(`(() => {
    const el = document.getElementById('opt-model');
    el.value = 'auto';
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  ui = await readUi();
  assert.equal(ui.modelValue, 'auto');
  assert.match(ui.modelHint, /自动：根据当前显卡显存与系统内存选择合适模型/);
  await evaluate(`(() => {
    const el = document.getElementById('opt-model');
    el.value = 'small';
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  ui = await readUi();
  assert.equal(ui.modelValue, 'small');
  assert.equal(ui.modelHint, '显存占用约 2 GB（估算）');

  const surface = await evaluate(`(() => ({
    requireType: typeof window.require,
    processType: typeof window.process,
    bufferType: typeof window.Buffer,
    apiKeys: Object.keys(window.whisperx || {}).sort()
  }))()`);
  assert.equal(surface.requireType, 'undefined');
  assert.equal(surface.processType, 'undefined');
  assert.equal(surface.bufferType, 'undefined');
  assert.deepEqual(surface.apiKeys, [
    'checkEnvironment',
    'chooseLogDir',
    'choosePython',
    'getState',
    'onLog',
    'onLogsReset',
    'onMonitor',
    'onState',
    'openOutputDir',
    'resetLogDir',
    'resetOutputDir',
    'resetPython',
    'runDiagnostics',
    'selectAudio',
    'selectOutputDir',
    'setLogLevel',
    'setMonitorEnabled',
    'startTask',
    'stopTask',
  ]);

  // 2. Select audio through IPC + native-dialog stub.
  await click('btn-select-audio');
  await waitFor(
    'audio selection rendered',
    `document.getElementById('audio-selected').hidden === false`
  );
  ui = await readUi();
  assert.equal(ui.audioName, 'demo audio.wav');
  assert.equal(ui.audioDir, AUDIO_DIR);
  assert.equal(ui.audioFullPath, AUDIO_PATH);
  assert.equal(ui.outputPath, AUDIO_DIR);
  assert.equal(ui.outputBadge, '默认');
  assert.equal(ui.outputBadgeHidden, false);
  assert.equal(ui.startDisabled, false);
  assert.match(ui.startHint, /配置已就绪/);

  // 3. Diarization settings validation.
  await evaluate(`(() => {
    const box = document.getElementById('opt-diarize');
    box.checked = true;
    box.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  ui = await readUi();
  assert.equal(ui.speakerSettingsHidden, false);

  await evaluate(`(() => {
    const min = document.getElementById('opt-min-speakers');
    const max = document.getElementById('opt-max-speakers');
    min.value = '5';
    max.value = '2';
    min.dispatchEvent(new Event('input', { bubbles: true }));
    max.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  ui = await readUi();
  assert.equal(ui.speakerErrorHidden, false);
  assert.match(ui.speakerError, /不能大于/);
  assert.equal(ui.startDisabled, true);

  await evaluate(`(() => {
    const min = document.getElementById('opt-min-speakers');
    const max = document.getElementById('opt-max-speakers');
    min.value = '2';
    max.value = '4';
    min.dispatchEvent(new Event('input', { bubbles: true }));
    max.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  ui = await readUi();
  assert.equal(ui.speakerErrorHidden, true);
  assert.equal(ui.startDisabled, false);

  // 4. Run a successful task and observe real phase transitions.
  scenario = 'success';
  await click('btn-start');
  await waitFor(
    'loading phase',
    `document.getElementById('status-label').textContent === '正在加载模型'`
  );
  ui = await readUi();
  assert.equal(ui.statusTone, 'accent');
  assert.equal(ui.startHidden, true);
  assert.equal(ui.stopHidden, false);
  assert.equal(ui.stopDisabled, false);
  assert.equal(ui.progressHidden, false);
  assert.equal(ui.progressHasValue, false);
  assert.equal(ui.modelDisabled, true);
  assert.equal(ui.changeAudioDisabled, true);
  assert.equal(ui.selectOutputDisabled, true);
  assert.equal(ui.settingsDisabled, false);
  assert.equal(ui.statusLabel.includes('%'), false);
  assert.equal(ui.startHint.includes('%'), false);

  await waitFor(
    'transcribing phase',
    `document.getElementById('status-label').textContent === '转写中'`
  );
  await waitFor(
    'live parsed transcript',
    `document.getElementById('parsed-output-section').hidden === false &&
      document.getElementById('parsed-output-text').textContent === '实时段落一\\n实时段落二' &&
      document.getElementById('parsed-output-meta').textContent === '解析中… · 2 段'`
  );
  assert.equal(
    await evaluate(`document.getElementById('parsed-output-empty').hidden === true`),
    true
  );

  await waitFor(
    'aligning phase',
    `document.getElementById('status-label').textContent === '对齐中'`
  );
  await waitFor(
    'success state',
    `document.getElementById('status-label').textContent === '转写完成'`
  );
  await waitFor(
    'final parsed output',
    `document.getElementById('parsed-output-text').textContent === '最终 TXT 内容\\n第二行\\n'`
  );

  ui = await readUi();
  assert.equal(ui.statusTone, 'success');
  assert.equal(ui.startHidden, false);
  assert.equal(ui.stopHidden, true);
  assert.equal(ui.progressHidden, true);
  assert.equal(ui.startDisabled, false);
  assert.equal(ui.modelDisabled, false);
  assert.equal(ui.changeAudioDisabled, false);
  assert.equal(ui.selectOutputDisabled, false);
  assert.equal(ui.settingsDisabled, false);
  assert.equal(ui.resultHidden, false);
  assert.equal(ui.resultTone, 'success');
  assert.equal(ui.resultTitle, '转写完成');
  assert.deepEqual(ui.resultFiles, ['demo audio.txt', 'demo audio.srt']);
  assert.equal(ui.resultOutputHidden, false);
  assert.equal(ui.resultOutputPath, AUDIO_DIR);
  assert.equal(ui.openOutputHidden, false);
  assert.equal(ui.openOutputDisabled, false);
  assert.equal(ui.logLineCount > 0, true);
  assert.equal(ui.logEmptyHidden, true);
  assert.match(ui.logText, /Performing transcription/);
  assert.match(ui.logText, /转写完成/);
  assert.match(ui.logCount, /行/);
  assert.equal(ui.parsedOutputHidden, false);
  assert.equal(ui.parsedOutputMeta, 'demo audio.txt · 2 行');
  assert.equal(ui.parsedOutputText, '最终 TXT 内容\n第二行\n');
  assert.equal(ui.parsedOutputTextHidden, false);
  assert.equal(ui.parsedOutputEmptyHidden, true);
  assert.equal(fs.readFileSync(AUDIO_PATH, 'utf8'), 'fake-audio-bytes');

  const dailyLogPath = logger.getStatus().filePath;
  assert.equal(path.dirname(dailyLogPath), LOG_DIR);
  assert.equal(fs.existsSync(dailyLogPath), true);
  const logText = fs.readFileSync(dailyLogPath, 'utf8');
  assert.match(logText, /\[INFO\] \[task\] 开始转写：demo audio\.wav/);
  assert.match(logText, /\[INFO\] \[task\] 转写完成（退出码 0）/);
  assert.match(logText, /\[INFO\] \[cli\].*Performing transcription/);
  assert.doesNotMatch(logText, /Progress:/);
  assert.deepEqual(
    fs.readdirSync(AUDIO_DIR).sort(),
    ['demo audio.srt', 'demo audio.txt', 'demo audio.wav']
  );

  const spawnArgs = spawnArgsLog[0].args;
  assert.equal(spawnArgs[3], AUDIO_PATH);
  assert.equal(spawnArgs[spawnArgs.indexOf('--min_speakers') + 1], '2');
  assert.equal(spawnArgs[spawnArgs.indexOf('--max_speakers') + 1], '4');
  assert.ok(spawnArgs.includes('--diarize'));

  // Parsed output hides for non-TXT formats and returns for txt/all.
  await evaluate(`(() => {
    const el = document.getElementById('opt-format');
    el.value = 'srt';
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  ui = await readUi();
  assert.equal(ui.parsedOutputHidden, true);
  await evaluate(`(() => {
    const el = document.getElementById('opt-format');
    el.value = 'txt';
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  ui = await readUi();
  assert.equal(ui.parsedOutputHidden, false);
  assert.equal(ui.parsedOutputText, '最终 TXT 内容\n第二行\n');
  await evaluate(`(() => {
    const el = document.getElementById('opt-format');
    el.value = 'all';
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);

  const screenshotPath = process.env.WHISPERX_E2E_SCREENSHOT;
  if (screenshotPath) {
    // capturePage() can fail with UnknownVizError in headless/remote sessions;
    // CDP screenshots use Chromium's software compositor.
    const debuggerApi = win.webContents.debugger;
    debuggerApi.attach('1.3');
    try {
      await debuggerApi.sendCommand('Page.enable');
      const result = await debuggerApi.sendCommand('Page.captureScreenshot', {
        format: 'png',
        fromSurface: true,
        captureBeyondViewport: false,
      });
      fs.writeFileSync(screenshotPath, Buffer.from(result.data, 'base64'));
    } finally {
      try {
        debuggerApi.detach();
      } catch {
        // Ignore detach errors.
      }
    }
  }

  await click('btn-open-output');
  const openedStart = Date.now();
  while (openedPaths.length === 0 && Date.now() - openedStart < 2000) {
    await sleep(25);
  }
  assert.deepEqual(openedPaths, [AUDIO_DIR]);

  // 5. Conflict dialog: cancel does not spawn, confirm starts with overwrite.
  const beforeConflictSpawnCount = spawnCount;
  scenario = 'success';
  await click('btn-start');
  await waitFor('conflict dialog', `document.getElementById('conflict-dialog').open === true`);
  ui = await readUi();
  assert.deepEqual(ui.conflictItems, ['demo audio.txt', 'demo audio.srt']);
  assert.equal(spawnCount, beforeConflictSpawnCount);

  await click('btn-conflict-cancel');
  await waitFor('conflict dialog closed', `document.getElementById('conflict-dialog').open === false`);
  assert.equal(spawnCount, beforeConflictSpawnCount);

  await click('btn-start');
  await waitFor('conflict dialog again', `document.getElementById('conflict-dialog').open === true`);
  await click('btn-conflict-confirm');
  await waitFor(
    'success state after overwrite',
    `document.getElementById('status-label').textContent === '转写完成'`
  );
  assert.equal(spawnCount, beforeConflictSpawnCount + 1);

  // 6. Nonzero exit surfaces an error and keeps logs; retry remains possible.
  scenario = 'fail';
  await click('btn-start');
  await waitFor('conflict dialog for failing run', `document.getElementById('conflict-dialog').open === true`);
  await click('btn-conflict-confirm');
  await waitFor(
    'failure state',
    `document.getElementById('status-label').textContent === '转写失败'`
  );
  ui = await readUi();
  assert.equal(ui.resultTone, 'danger');
  assert.equal(ui.resultTitle, '转写失败');
  assert.match(ui.resultMessage, /退出码 1/);
  assert.match(ui.resultMessage, /boom from fake CLI/);
  assert.equal(ui.openOutputHidden, true);
  assert.match(ui.logText, /RuntimeError: boom from fake CLI/);
  assert.equal(ui.startHidden, false);
  assert.equal(ui.startDisabled, false);
  assert.equal(ui.resultHidden, false);
  assert.equal(ui.parsedOutputText, '');
  assert.equal(ui.parsedOutputEmpty, '本次任务未生成解析文本。');

  // 7. Stopping a running task terminates it and warns about partial output.
  scenario = 'long';
  await click('btn-start');
  await waitFor('conflict dialog for long run', `document.getElementById('conflict-dialog').open === true`);
  await click('btn-conflict-confirm');
  await waitFor(
    'running state for long task',
    `document.getElementById('status-label').textContent === '转写中' && document.getElementById('btn-stop').disabled === false`
  );
  await click('btn-stop');
  await waitFor(
    'stopping label',
    `document.getElementById('status-label').textContent === '正在停止'`
  );
  await waitFor(
    'stopped state',
    `document.getElementById('status-label').textContent === '已停止'`
  );
  ui = await readUi();
  assert.equal(ui.statusTone, 'warn');
  assert.equal(ui.resultTone, 'warn');
  assert.equal(ui.resultTitle, '任务已停止');
  assert.match(ui.resultMessage, /输出文件可能不完整/);
  assert.equal(ui.openOutputHidden, false);
  assert.equal(ui.startHidden, false);
  assert.equal(ui.stopHidden, true);
  assert.match(ui.logText, /正在停止任务/);
  assert.match(ui.logText, /任务已停止/);
  assert.equal(ui.parsedOutputText, '实时段落一\n实时段落二');
  assert.match(ui.parsedOutputEmpty, /任务未完成，以下为已解析的部分文本/);
  assert.match(ui.parsedOutputMeta, /未完成 · 2 段/);

  // 8. Settings dialog reflects the live environment state.
  await click('btn-open-settings');
  await waitFor('settings dialog', `document.getElementById('settings-dialog').open === true`);
  ui = await readUi();
  assert.equal(ui.settingsOpen, true);
  assert.equal(ui.logDir, LOG_DIR);
  assert.equal(ui.logDirBadge, '默认');
  assert.equal(ui.logDirBadgeHidden, false);
  assert.equal(ui.logFile, logger.getStatus().filePath);
  assert.equal(ui.logLevel, 'info');
  assert.equal(ui.logResetHidden, true);
  assert.equal(ui.logWriteErrorHidden, true);
  assert.equal(ui.logSettingsErrorHidden, true);

  // Changing level and log directory via the dialog persists immediately.
  await evaluate(`(() => {
    const el = document.getElementById('opt-log-level');
    el.value = 'debug';
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await waitFor(
    'log level persisted',
    `window.whisperx.getState().then((result) => result.state.settings.logLevel === 'debug')`
  );
  ui = await readUi();
  assert.equal(ui.logLevel, 'debug');
  assert.equal(ui.logSettingsErrorHidden, true);

  await click('btn-choose-log-dir');
  const normalizedCustomLogDir = path.normalize(CUSTOM_LOG_DIR);
  await waitFor(
    'custom log directory persisted',
    `window.whisperx.getState().then((result) => result.state.settings.logDir === ${JSON.stringify(
      normalizedCustomLogDir
    )})`
  );
  ui = await readUi();
  assert.equal(ui.logDir, normalizedCustomLogDir);
  assert.equal(ui.logDirBadge, '自定义');
  assert.equal(ui.logResetHidden, false);
  assert.equal(ui.logFile, logger.getStatus().filePath);
  assert.equal(path.dirname(ui.logFile), normalizedCustomLogDir);

  await click('btn-reset-log-dir');
  await waitFor(
    'default log directory restored',
    `window.whisperx.getState().then((result) => result.state.settings.logDir === ${JSON.stringify(
      LOG_DIR
    )})`
  );
  ui = await readUi();
  assert.equal(ui.logDir, LOG_DIR);
  assert.equal(ui.logDirBadge, '默认');
  assert.equal(ui.logResetHidden, true);
  assert.equal(ui.logFile, logger.getStatus().filePath);

  await click('settings-tab-environment');
  await waitFor(
    'environment settings tab',
    `document.getElementById('settings-panel-environment').hidden === false`
  );
  ui = await readUi();
  assert.equal(ui.settingsOpen, true);
  assert.equal(ui.settingsEnvPill, '环境就绪');
  assert.equal(ui.envCheckPython, 'ok');
  assert.equal(ui.envCheckWhisperx, 'ok');
  assert.equal(ui.envCheckFfmpeg, 'ok');
  assert.equal(ui.pythonPath, FAKE_PYTHON);
  assert.equal(ui.pythonSource, '自动检测');

  await click('btn-settings-done');
  await waitFor('settings dialog closed', `document.getElementById('settings-dialog').open === false`);

  await sleep(100);
  assert.deepEqual(mainErrors, []);
  assert.deepEqual(consoleErrors, []);
}

app.whenReady().then(async () => {
  let exitCode = 0;
  try {
    createController();
    registerIpcHandlers();
    await controller.refreshEnvironment();
    await runSmoke();
    // eslint-disable-next-line no-console
    console.log('E2E smoke test passed: env, selection, phases, success, conflict, failure, stop, settings, sandbox.');
  } catch (error) {
    exitCode = 1;
    // eslint-disable-next-line no-console
    console.error('E2E smoke test failed:', error);
    if (consoleErrors.length) {
      // eslint-disable-next-line no-console
      console.error('Renderer errors:', consoleErrors);
    }
    if (mainErrors.length) {
      // eslint-disable-next-line no-console
      console.error('Main errors:', mainErrors);
    }
  } finally {
    try {
      if (logger) logger.close();
    } catch {
      // Ignore cleanup errors.
    }
    try {
      if (win && !win.isDestroyed()) win.destroy();
    } catch {
      // Ignore cleanup errors.
    }
    try {
      fs.rmSync(TEST_ROOT, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors.
    }
    app.exit(exitCode);
  }
});
