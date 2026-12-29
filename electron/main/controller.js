'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn: nodeSpawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { StringDecoder } = require('node:string_decoder');

const { AppError } = require('./errors');
const {
  AUTO_MODEL,
  CATALOG,
  LIMITS,
  AUDIO_EXTENSIONS,
  resolveAutoModel,
} = require('./catalog');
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
} = require('./cli');
const {
  resolvePython: defaultResolvePython,
  buildTaskEnvironment,
  checkEnvironment: defaultCheckEnvironment,
  runDiagnostics: defaultRunDiagnostics,
} = require('./environment');
const { SettingsStore } = require('./settings');
const {
  AppLogger,
  LOG_LEVELS,
  normalizeLogLevel,
  resolveDefaultLogDir,
  resolveLogFilePath,
} = require('./logger');
const {
  killProcessTree: defaultKillProcessTree,
  forceKillProcessTree: defaultForceKillProcessTree,
} = require('./process-tree');

const ACTIVE_STATUSES = new Set(['starting', 'running', 'stopping']);
const OPENABLE_STATUSES = new Set(['succeeded', 'stopped']);
const STARTUP_TRANSITION_MS = 600;
const FORCE_KILL_DELAY_MS = 4000;
const DEFAULT_STOP_TIMEOUT_MS = 20000;
const DEFAULT_APP_INFO = Object.freeze({
  name: 'WhisperX Desktop',
  version: '0.1.0',
  electron: null,
  node: null,
  chrome: null,
});

function normalizeAppInfo(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const text = (value, fallback = null) =>
    typeof value === 'string' && value.trim() ? value.trim() : fallback;
  return {
    name: text(source.name, DEFAULT_APP_INFO.name),
    version: text(source.version, DEFAULT_APP_INFO.version),
    electron: text(source.electron, process.versions.electron || null),
    node: text(source.node, process.versions.node || null),
    chrome: text(source.chrome, process.versions.chrome || null),
  };
}

function createIdleTask() {
  return {
    status: 'idle',
    phase: null,
    startedAt: null,
    finishedAt: null,
    exitCode: null,
    signal: null,
    error: null,
    audioName: null,
    output: null,
    createdFiles: [],
    progress: null,
    outputText: null,
  };
}

const TXT_OUTPUT_FORMATS = new Set(['txt', 'all']);

function isTxtOutputFormat(format) {
  return TXT_OUTPUT_FORMATS.has(format);
}

function resolveOutputTextPath(audioPath, outputDir) {
  return path.join(outputDir, `${path.parse(audioPath).name}.txt`);
}

function formatError(error) {
  if (!error) return '未知错误';
  if (typeof error === 'string') return error;
  if (typeof error.message === 'string' && error.message.trim()) return error.message;
  return String(error);
}

function trimIncompleteUtf8Tail(buffer) {
  let end = buffer.length;
  if (end === 0) return 0;
  let index = end - 1;
  let continuation = 0;
  while (index >= 0 && (buffer[index] & 0xc0) === 0x80 && continuation < 3) {
    index -= 1;
    continuation += 1;
  }
  if (index < 0) return end;
  const lead = buffer[index];
  let expected = 0;
  if ((lead & 0x80) === 0) expected = 1;
  else if ((lead & 0xe0) === 0xc0) expected = 2;
  else if ((lead & 0xf0) === 0xe0) expected = 3;
  else if ((lead & 0xf8) === 0xf0) expected = 4;
  else return index;
  return end - index >= expected ? end : index;
}

function countNormalizedLines(text) {
  if (typeof text !== 'string' || text.length === 0) return 0;
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines.length;
}

function checkWritableDirectory(dirPath, fsImpl = fs) {
  let stats;
  try {
    stats = fsImpl.statSync(dirPath);
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      return { ok: false, code: 'MISSING', detail: '目录不存在' };
    }
    if (error && (error.code === 'EACCES' || error.code === 'EPERM')) {
      return { ok: false, code: 'NO_ACCESS', detail: '没有访问权限' };
    }
    return { ok: false, code: 'UNREADABLE', detail: '无法访问目录' };
  }
  if (!stats.isDirectory()) {
    return { ok: false, code: 'NOT_DIRECTORY', detail: '路径不是文件夹' };
  }
  // accessSync(W_OK) is unreliable on Windows (it only inspects the read-only
  // attribute), so writability is verified with a real create-and-delete probe.
  const probePath = path.join(
    dirPath,
    `.whisperx-write-probe-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  );
  let handle = null;
  try {
    handle = fsImpl.openSync(probePath, 'wx');
  } catch {
    return { ok: false, code: 'NOT_WRITABLE', detail: '目录不可写' };
  }
  try {
    fsImpl.closeSync(handle);
  } catch {
    // Nothing else to do; deletion below still runs.
  }
  try {
    fsImpl.unlinkSync(probePath);
  } catch {
    // The directory itself is writable; a stale probe file is harmless.
  }
  return { ok: true };
}

function readFileProblem(filePath, fsImpl = fs) {
  let stats;
  try {
    stats = fsImpl.statSync(filePath);
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      return { error: `文件不存在：${filePath}` };
    }
    if (error && (error.code === 'EACCES' || error.code === 'EPERM')) {
      return { error: `没有权限访问文件：${filePath}` };
    }
    return { error: `无法访问文件：${filePath}` };
  }
  if (!stats.isFile()) {
    return { error: `所选路径不是文件：${filePath}` };
  }
  try {
    fsImpl.accessSync(filePath, fs.constants.R_OK);
  } catch {
    return { error: `文件不可读：${filePath}` };
  }
  return { stats };
}

class AppController {
  constructor(options) {
    if (!options || typeof options !== 'object') {
      throw new TypeError('AppController options are required');
    }
    if (!options.projectRoot) throw new TypeError('projectRoot is required');
    if (!options.dialog) throw new TypeError('dialog is required');
    if (!options.shell) throw new TypeError('shell is required');

    this.projectRoot = options.projectRoot;
    this.platform = options.platform || process.platform;
    this.fs = options.fs || fs;
    this.now = options.now || (() => Date.now());
    this.randomUUID = options.randomUUID || (() => randomUUID());
    this.totalmem = typeof options.totalmem === 'function' ? options.totalmem : os.totalmem;
    this.dialog = options.dialog;
    this.shell = options.shell;
    this.getWindow = options.getWindow || (() => null);
    this.broadcast = options.broadcast || { state() {}, log() {}, logsReset() {} };
    this.envVars = options.env || process.env;
    this.spawnImpl = options.spawnImpl || nodeSpawn;
    this.killProcessTree =
      options.killProcessTree ||
      ((pid, child) => defaultKillProcessTree(pid, child, { platform: this.platform }));
    this.forceKillProcessTree =
      options.forceKillProcessTree ||
      ((pid, child) => defaultForceKillProcessTree(pid, child, { platform: this.platform }));
    this.checkEnvironmentFn = options.checkEnvironment || defaultCheckEnvironment;
    this.resolvePythonFn = options.resolvePython || defaultResolvePython;

    this.settingsStore =
      options.settingsStore ||
      new SettingsStore(path.join(options.userDataDir, 'settings.json'), this.fs);
    this.settings = this.settingsStore.load();
    this.defaultLogDir = path.normalize(
      options.defaultLogDir ||
        resolveDefaultLogDir({
          isPackaged: false,
          executablePath: process.execPath,
          projectRoot: options.projectRoot,
        })
    );
    this.loggingError = null;
    this.logger =
      options.logger ||
      new AppLogger({
        dir: this.defaultLogDir,
        level: this.settings.logLevel,
      });
    if (this.logger && typeof this.logger === 'object') {
      try {
        const previousStatusHandler = this.logger.onStatusChange;
        this.logger.onStatusChange = (payload) => {
          this._handleLoggerStatusChange(payload);
          if (typeof previousStatusHandler === 'function') {
            try {
              previousStatusHandler(payload);
            } catch {
              // External status listeners are best-effort too.
            }
          }
        };
      } catch {
        // A frozen/foreign logger simply will not push status updates.
      }
    }
    const reportError =
      options.reportError ||
      ((error) => {
        // eslint-disable-next-line no-console
        console.error(error);
      });
    this.reportError = (error) => {
      this._writeLog('error', 'app', `未捕获异常：${formatError(error)}`);
      return reportError(error);
    };
    this.monitor = options.monitor || null;
    this.appInfo = normalizeAppInfo(options.appInfo);
    this.runDiagnosticsFn = options.runDiagnostics || defaultRunDiagnostics;
    this.statfsImpl = options.statfsImpl || null;
    this.statfs = options.statfs || null;

    this.revision = 0;
    this.audioSelection = null;
    this.outputPref = { kind: 'default' };
    this.outputSelection = null;
    this.outputError = null;
    this.task = createIdleTask();
    this.logs = [];
    this.run = null;
    this.lastOutputDir = null;

    this.envSeq = 0;
    this.envPromise = null;
    this.env = { status: 'unchecked', pythonPath: null };
    this.resolvedPython = this._resolvePython();

    this.pendingLogEntries = [];
    this.pendingLogFlushScheduled = false;
    this.stopTimeoutMs =
      typeof options.stopTimeoutMs === 'number' && options.stopTimeoutMs > 0
        ? options.stopTimeoutMs
        : DEFAULT_STOP_TIMEOUT_MS;

    const status = this._configureLogger();
    if (status && typeof status.error === 'string' && status.error) {
      this.loggingError = status.error;
    }
  }

  _customLogDir() {
    const custom = this.settings && this.settings.logDir;
    if (typeof custom === 'string' && custom.trim() !== '' && path.isAbsolute(custom)) {
      return path.normalize(custom);
    }
    return null;
  }

  _effectiveLogDir() {
    return this._customLogDir() || this.defaultLogDir;
  }

  _configureLogger() {
    if (!this.logger || typeof this.logger.configure !== 'function') return null;
    try {
      return this.logger.configure({
        dir: this._effectiveLogDir(),
        level: normalizeLogLevel(this.settings.logLevel),
      });
    } catch {
      return null;
    }
  }

  _writeLog(level, scope, message) {
    if (!this.logger || typeof this.logger[level] !== 'function') return;
    try {
      this.logger[level](scope, message);
    } catch {
      // File logging must never affect transcription or UI state.
    }
  }

  _handleLoggerStatusChange(payload) {
    const next = payload && typeof payload.error === 'string' && payload.error ? payload.error : null;
    if (next === this.loggingError) return;
    this.loggingError = next;
    if (this.broadcast && typeof this._emitState === 'function') this._emitState();
  }

  // ---------------------------------------------------------------------------
  // State and snapshots

  isTaskActive() {
    return ACTIVE_STATUSES.has(this.task.status);
  }

  _resolvePython() {
    return this.resolvePythonFn({
      projectRoot: this.projectRoot,
      customPath: this.settings.pythonPath || null,
      env: this.envVars,
      platform: this.platform,
      fsImpl: this.fs,
    });
  }

  isMonitorEnabled() {
    return this.settings.monitorEnabled !== false;
  }

  _publicSettings() {
    const resolved = this.resolvedPython || { path: null, source: 'missing', found: false };
    const logDir = this._effectiveLogDir();
    return {
      pythonPath: resolved.path || null,
      source: resolved.source,
      isCustom: resolved.source === 'custom',
      found: Boolean(resolved.found),
      monitorEnabled: this.isMonitorEnabled(),
      logDir,
      logDirIsDefault: !this._customLogDir(),
      logLevel: normalizeLogLevel(this.settings.logLevel),
      logFileToday: resolveLogFilePath(logDir, new Date(this.now())),
      loggingError: this.loggingError || null,
    };
  }

  _publicEnvironment() {
    if (this.env.status === 'checking') {
      return {
        status: 'checking',
        pythonPath: this.env.pythonPath || null,
        message: '正在检查本地环境…',
      };
    }
    if (this.env.status === 'unchecked') {
      return {
        status: 'unchecked',
        pythonPath: this.resolvedPython.path || null,
        message: null,
      };
    }
    return {
      status: this.env.status,
      ok: Boolean(this.env.ok),
      pythonPath: this.env.pythonPath || null,
      checkedAt: this.env.checkedAt || null,
      python: this.env.python ? { ...this.env.python } : null,
      whisperx: this.env.whisperx ? { ...this.env.whisperx } : null,
      ffmpeg: this.env.ffmpeg ? { ...this.env.ffmpeg } : null,
      message: this.env.message || null,
    };
  }

  _snapshot(includeLogs = false) {
    const snapshot = {
      revision: this.revision,
      catalog: CATALOG,
      app: { ...this.appInfo },
      settings: this._publicSettings(),
      environment: this._publicEnvironment(),
      audio: this.audioSelection
        ? {
            id: this.audioSelection.id,
            name: this.audioSelection.name,
            directory: this.audioSelection.directory,
            fullPath: this.audioSelection.fullPath,
            sizeBytes: this.audioSelection.sizeBytes,
          }
        : null,
      output: this.outputSelection
        ? {
            id: this.outputSelection.id,
            path: this.outputSelection.path,
            isDefault: this.outputSelection.isDefault,
          }
        : null,
      outputError: this.outputError,
      task: {
        ...this.task,
        output: this.task.output ? { ...this.task.output } : null,
        createdFiles: [...this.task.createdFiles],
        progress: this.task.progress ? { ...this.task.progress } : null,
        outputText: this.task.outputText ? { ...this.task.outputText } : null,
      },
    };
    if (includeLogs) {
      snapshot.logs = this.logs.map((entry) => ({ ...entry }));
    }
    return snapshot;
  }

  _emitState() {
    this.revision += 1;
    const snapshot = this._snapshot(false);
    this.broadcast.state(snapshot);
    return snapshot;
  }

  getState() {
    return { ok: true, state: this._snapshot(true) };
  }

  _errorResult(error) {
    if (error instanceof AppError) {
      return {
        ok: false,
        code: error.code,
        error: error.message,
        state: this._snapshot(false),
      };
    }
    this.reportError(error);
    return {
      ok: false,
      code: 'INTERNAL_ERROR',
      error: `操作失败：${error && error.message ? error.message : '未知错误'}`,
      state: this._snapshot(false),
    };
  }

  _activeRejection() {
    if (!this.isTaskActive()) return null;
    return {
      ok: false,
      code: 'TASK_ACTIVE',
      error: '已有转写任务正在运行，完成或停止后再修改配置。',
      state: this._snapshot(false),
    };
  }

  // ---------------------------------------------------------------------------
  // Environment

  async refreshEnvironment() {
    const seq = (this.envSeq += 1);
    this.resolvedPython = this._resolvePython();
    const pythonPath = this.resolvedPython.path || null;
    this.env = { status: 'checking', pythonPath };
    this._emitState();

    const promise = (async () => {
      let result;
      try {
        result = await this.checkEnvironmentFn({
          pythonPath,
          projectRoot: this.projectRoot,
          env: this.envVars,
        });
      } catch (error) {
        const message = `环境检查异常：${error && error.message ? error.message : '未知错误'}`;
        result = {
          ok: false,
          pythonPath,
          checkedAt: new Date().toISOString(),
          python: { ok: false, version: null, error: message },
          whisperx: { ok: false, version: null, error: '环境检查异常。' },
          ffmpeg: { ok: false, version: null, error: '环境检查异常。' },
          message,
        };
      }

      this._logEnvironmentSummary(result);
      if (seq === this.envSeq) {
        this.env = { status: result.ok ? 'ok' : 'error', ...result };
        this._emitState();
      }
      return result;
    })();

    this.envPromise = promise;
    try {
      await promise;
    } finally {
      if (this.envPromise === promise) this.envPromise = null;
    }
    return this._publicEnvironment();
  }

  async checkEnvironment() {
    const active = this._activeRejection();
    if (active) return active;
    await this.refreshEnvironment();
    return { ok: true, state: this._snapshot(false) };
  }

  _envMatchesCurrent() {
    return (
      this.env.status === 'ok' &&
      this.env.pythonPath === this.resolvedPython.path &&
      this.resolvedPython.found !== false
    );
  }

  _logEnvironmentSummary(result) {
    const describe = (item) => {
      if (!item || !item.ok) return '不可用';
      return typeof item.version === 'string' && item.version.trim()
        ? item.version.trim()
        : '可用';
    };
    const source = result && typeof result === 'object' ? result : {};
    const summary = `环境检查${source.ok ? '通过' : '未通过'}：Python ${describe(
      source.python
    )}，WhisperX ${describe(source.whisperx)}，ffmpeg ${describe(source.ffmpeg)}`;
    const detail =
      !source.ok && source.message ? `；${truncateText(String(source.message), 300)}` : '';
    this._writeLog('info', 'env', `${summary}${detail}`);
  }

  /**
   * Persists and applies the monitor panel setting. Allowed while a task is
   * running so the monitor can be toggled at any time.
   */
  async setMonitorEnabled(enabled) {
    if (typeof enabled !== 'boolean') {
      return {
        ok: false,
        code: 'INVALID_REQUEST',
        error: '监控开关参数无效。',
        state: this._snapshot(false),
      };
    }

    let saved;
    try {
      saved = this.settingsStore.save({ ...this.settings, monitorEnabled: enabled });
    } catch (error) {
      return {
        ok: false,
        code: 'SETTINGS_WRITE_FAILED',
        error: `无法保存设置：${error && error.message ? error.message : '未知错误'}`,
        state: this._snapshot(false),
      };
    }

    this.settings = { ...this.settings, ...saved };
    this._writeLog('info', 'settings', `监控浮框：${saved.monitorEnabled ? '启用' : '停用'}`);
    if (this.monitor && typeof this.monitor.setEnabled === 'function') {
      try {
        this.monitor.setEnabled(this.isMonitorEnabled());
      } catch (error) {
        this.reportError(error);
      }
    }
    const state = this._emitState();
    return { ok: true, state };
  }

  /**
   * Runs the seven read-only diagnostic probes. Results are returned only to
   * the renderer and are never persisted. Blocked while a task is active.
   */
  async runDiagnostics() {
    const active = this._activeRejection();
    if (active) return active;

    const outputDir = this.outputSelection
      ? this.outputSelection.path
      : this.audioSelection
        ? this.audioSelection.directory
        : null;
    const probeNvidiaSmi =
      this.monitor && typeof this.monitor.getGpuAvailability === 'function'
        ? () => this.monitor.getGpuAvailability()
        : null;

    this._writeLog('info', 'env', '开始一键诊断。');
    try {
      const diagnostics = await this.runDiagnosticsFn({
        pythonPath: this.resolvedPython.path || null,
        projectRoot: this.projectRoot,
        outputDir,
        env: this.envVars,
        fsImpl: this.fs,
        platform: this.platform,
        probeNvidiaSmi,
        statfsImpl: this.statfsImpl,
        statfs: this.statfs,
      });
      const counts = { ok: 0, warn: 0, fail: 0, skip: 0 };
      const items = diagnostics && Array.isArray(diagnostics.items) ? diagnostics.items : [];
      for (const item of items) {
        const status = item && counts[item.status] !== undefined ? item.status : 'skip';
        counts[status] += 1;
      }
      this._writeLog(
        'info',
        'env',
        `一键诊断完成：通过 ${counts.ok}，警告 ${counts.warn}，失败 ${counts.fail}，跳过 ${counts.skip}。`
      );
      return { ok: true, diagnostics, state: this._snapshot(false) };
    } catch (error) {
      return this._errorResult(error);
    }
  }

  // ---------------------------------------------------------------------------
  // Selections

  async _openDialog(options) {
    const win = this.getWindow ? this.getWindow() : null;
    if (win && typeof this.dialog.showOpenDialog === 'function') {
      return this.dialog.showOpenDialog(win, options);
    }
    return this.dialog.showOpenDialog(options);
  }

  _refreshOutputSelection() {
    if (!this.audioSelection) {
      this.outputSelection = null;
      this.outputError = null;
      return;
    }

    const isDefault = this.outputPref.kind === 'default';
    const dir = isDefault ? this.audioSelection.directory : this.outputPref.dirPath;
    const check = checkWritableDirectory(dir, this.fs);
    if (!check.ok) {
      this.outputSelection = null;
      this.outputError = isDefault
        ? `默认输出目录不可用（${check.detail}）：${dir}。请选择其他可写目录。`
        : `输出目录不可用（${check.detail}）：${dir}。请重新选择。`;
      return;
    }

    this.outputSelection = {
      id: this.randomUUID(),
      path: dir,
      isDefault,
    };
    this.outputError = null;
  }

  async selectAudio() {
    const active = this._activeRejection();
    if (active) return active;

    let result;
    try {
      result = await this._openDialog({
        title: '选择音频文件',
        properties: ['openFile'],
        filters: [
          { name: '音频文件', extensions: [...AUDIO_EXTENSIONS] },
          { name: '所有文件', extensions: ['*'] },
        ],
      });
    } catch (error) {
      return {
        ok: false,
        code: 'DIALOG_ERROR',
        error: `无法打开文件选择对话框：${error && error.message ? error.message : '未知错误'}`,
        state: this._snapshot(false),
      };
    }

    if (!result || result.canceled || !Array.isArray(result.filePaths) || !result.filePaths[0]) {
      return { ok: true, canceled: true, state: this._snapshot(false) };
    }

    const selectedPath = result.filePaths[0];
    const problem = readFileProblem(selectedPath, this.fs);
    if (problem.error) {
      return {
        ok: false,
        code: 'AUDIO_UNAVAILABLE',
        error: `${problem.error}。请重新选择音频文件。`,
        state: this._snapshot(false),
      };
    }

    this.audioSelection = {
      id: this.randomUUID(),
      name: path.basename(selectedPath),
      directory: path.dirname(selectedPath),
      fullPath: selectedPath,
      sizeBytes: problem.stats.size,
    };
    this._refreshOutputSelection();
    const state = this._emitState();
    return { ok: true, state };
  }

  async selectOutputDir() {
    const active = this._activeRejection();
    if (active) return active;

    if (!this.audioSelection) {
      return {
        ok: false,
        code: 'NO_AUDIO',
        error: '请先选择音频文件。',
        state: this._snapshot(false),
      };
    }

    let result;
    try {
      result = await this._openDialog({
        title: '选择输出目录',
        properties: ['openDirectory', 'createDirectory'],
        defaultPath: this.outputSelection ? this.outputSelection.path : this.audioSelection.directory,
      });
    } catch (error) {
      return {
        ok: false,
        code: 'DIALOG_ERROR',
        error: `无法打开目录选择对话框：${error && error.message ? error.message : '未知错误'}`,
        state: this._snapshot(false),
      };
    }

    if (!result || result.canceled || !Array.isArray(result.filePaths) || !result.filePaths[0]) {
      return { ok: true, canceled: true, state: this._snapshot(false) };
    }

    const dir = result.filePaths[0];
    const check = checkWritableDirectory(dir, this.fs);
    if (!check.ok) {
      return {
        ok: false,
        code: 'OUTPUT_UNWRITABLE',
        error: `所选输出目录不可用（${check.detail}）：${dir}`,
        state: this._snapshot(false),
      };
    }

    this.outputPref = { kind: 'custom', dirPath: dir };
    this._refreshOutputSelection();
    const state = this._emitState();
    return { ok: true, state };
  }

  resetOutputDir() {
    const active = this._activeRejection();
    if (active) return active;

    if (!this.audioSelection) {
      return {
        ok: false,
        code: 'NO_AUDIO',
        error: '请先选择音频文件。',
        state: this._snapshot(false),
      };
    }

    this.outputPref = { kind: 'default' };
    this._refreshOutputSelection();
    const state = this._emitState();
    return { ok: true, state };
  }

  // ---------------------------------------------------------------------------
  // Python settings

  async _applyPythonChoice(pythonPath) {
    let saved;
    try {
      saved = this.settingsStore.save({
        ...this.settings,
        pythonPath,
        monitorEnabled: this.isMonitorEnabled(),
      });
    } catch (error) {
      return {
        ok: false,
        code: 'SETTINGS_WRITE_FAILED',
        error: `无法保存设置：${error && error.message ? error.message : '未知错误'}`,
        state: this._snapshot(false),
      };
    }
    this.settings = { ...this.settings, ...saved };
    this.resolvedPython = this._resolvePython();
    this._writeLog(
      'info',
      'settings',
      `Python 解释器：${this.settings.pythonPath || '自动检测'}`
    );
    await this.refreshEnvironment();
    return { ok: true, state: this._snapshot(false) };
  }

  async choosePython() {
    const active = this._activeRejection();
    if (active) return active;

    const filters =
      this.platform === 'win32'
        ? [
            { name: 'Python 可执行文件', extensions: ['exe'] },
            { name: '所有文件', extensions: ['*'] },
          ]
        : [{ name: '所有文件', extensions: ['*'] }];

    let result;
    try {
      result = await this._openDialog({
        title: '选择 Python 解释器',
        properties: ['openFile', 'showHiddenFiles'],
        filters,
        defaultPath: this.resolvedPython.path
          ? path.dirname(this.resolvedPython.path)
          : this.projectRoot,
      });
    } catch (error) {
      return {
        ok: false,
        code: 'DIALOG_ERROR',
        error: `无法打开文件选择对话框：${error && error.message ? error.message : '未知错误'}`,
        state: this._snapshot(false),
      };
    }

    if (!result || result.canceled || !Array.isArray(result.filePaths) || !result.filePaths[0]) {
      return { ok: true, canceled: true, state: this._snapshot(false) };
    }

    const picked = result.filePaths[0];
    const problem = readFileProblem(picked, this.fs);
    if (problem.error) {
      return {
        ok: false,
        code: 'PYTHON_FILE_INVALID',
        error: `${problem.error}。请选择 Python 可执行文件。`,
        state: this._snapshot(false),
      };
    }

    return this._applyPythonChoice(path.resolve(picked));
  }

  async resetPython() {
    const active = this._activeRejection();
    if (active) return active;
    return this._applyPythonChoice(null);
  }

  // ---------------------------------------------------------------------------
  // Logging settings (allowed while a task is running)

  _saveLogSettings(patch, successMessage) {
    let saved;
    try {
      saved = this.settingsStore.save({
        ...this.settings,
        ...patch,
      });
    } catch (error) {
      return {
        ok: false,
        code: 'SETTINGS_WRITE_FAILED',
        error: `无法保存设置：${error && error.message ? error.message : '未知错误'}`,
        state: this._snapshot(false),
      };
    }
    this.settings = { ...this.settings, ...saved };
    this._configureLogger();
    if (successMessage) this._writeLog('info', 'settings', successMessage);
    const state = this._emitState();
    return { ok: true, state };
  }

  async chooseLogDir() {
    let result;
    try {
      result = await this._openDialog({
        title: '选择日志目录',
        properties: ['openDirectory', 'createDirectory'],
        defaultPath: this._effectiveLogDir(),
      });
    } catch (error) {
      return {
        ok: false,
        code: 'DIALOG_ERROR',
        error: `无法打开目录选择对话框：${error && error.message ? error.message : '未知错误'}`,
        state: this._snapshot(false),
      };
    }

    if (!result || result.canceled || !Array.isArray(result.filePaths) || !result.filePaths[0]) {
      return { ok: true, canceled: true, state: this._snapshot(false) };
    }

    const dir = path.normalize(path.resolve(result.filePaths[0]));
    try {
      this.fs.mkdirSync(dir, { recursive: true });
    } catch (error) {
      return {
        ok: false,
        code: 'LOG_DIR_UNWRITABLE',
        error: `所选日志目录不可用（无法创建目录：${formatError(error)}）：${dir}`,
        state: this._snapshot(false),
      };
    }
    const check = checkWritableDirectory(dir, this.fs);
    if (!check.ok) {
      return {
        ok: false,
        code: 'LOG_DIR_UNWRITABLE',
        error: `所选日志目录不可用（${check.detail}）：${dir}`,
        state: this._snapshot(false),
      };
    }

    return this._saveLogSettings(
      { logDir: dir, logLevel: normalizeLogLevel(this.settings.logLevel) },
      `日志目录已更改：${dir}`
    );
  }

  resetLogDir() {
    const dir = this.defaultLogDir;
    return this._saveLogSettings(
      { logDir: null, logLevel: normalizeLogLevel(this.settings.logLevel) },
      `恢复默认日志目录：${dir}`
    );
  }

  setLogLevel(level) {
    if (typeof level !== 'string' || !LOG_LEVELS.includes(level)) {
      return {
        ok: false,
        code: 'INVALID_REQUEST',
        error: '日志级别无效。',
        state: this._snapshot(false),
      };
    }
    return this._saveLogSettings(
      { logDir: this.settings.logDir, logLevel: level },
      `日志级别已更改：${level}`
    );
  }

  // ---------------------------------------------------------------------------
  // Task lifecycle

  async _resolveModelSelection(options) {
    if (options.model !== AUTO_MODEL) {
      return {
        model: options.model,
        requested: options.model,
        auto: false,
        reason: null,
        source: null,
      };
    }

    let gpuTotalMemMiB = null;
    if (this.monitor && typeof this.monitor.getGpuMemoryTotalMiB === 'function') {
      try {
        gpuTotalMemMiB = await this.monitor.getGpuMemoryTotalMiB();
      } catch (error) {
        this.reportError(error);
      }
    }

    let totalMemBytes = null;
    try {
      const value = Number(this.totalmem());
      totalMemBytes = Number.isFinite(value) && value > 0 ? value : null;
    } catch (error) {
      this.reportError(error);
    }

    const resolution = resolveAutoModel({
      device: options.device,
      gpuTotalMemMiB,
      totalMemBytes,
    });
    return {
      model: resolution.model,
      requested: AUTO_MODEL,
      auto: true,
      reason: resolution.reason,
      source: resolution.source,
    };
  }

  async startTask(payload) {
    if (this.isTaskActive()) {
      return {
        ok: false,
        code: 'TASK_ACTIVE',
        error: '已有转写任务正在运行，请等待完成或先停止。',
        state: this._snapshot(false),
      };
    }

    try {
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        throw new AppError('INVALID_REQUEST', '转写请求格式无效。');
      }
      if (!this.audioSelection) {
        throw new AppError('NO_AUDIO', '请先选择音频文件。');
      }
      if (payload.audioId !== this.audioSelection.id) {
        throw new AppError('STALE_SELECTION', '音频选择已变更，请重新选择文件。');
      }
      if (!this.outputSelection) {
        throw new AppError('NO_OUTPUT', this.outputError || '请选择可写的输出目录。');
      }
      if (payload.outputId !== this.outputSelection.id) {
        throw new AppError('STALE_SELECTION', '输出目录已变更，请重新确认输出目录。');
      }

      const requestedOptions = normalizeOptions(payload.options);
      const audioPath = this.audioSelection.fullPath;
      const fileCheck = readFileProblem(audioPath, this.fs);
      if (fileCheck.error) {
        throw new AppError('AUDIO_UNAVAILABLE', `${fileCheck.error}。请重新选择音频文件。`);
      }

      const outputDir = this.outputSelection.path;
      const outputCheck = checkWritableDirectory(outputDir, this.fs);
      if (!outputCheck.ok) {
        this._refreshOutputSelection();
        this._emitState();
        throw new AppError(
          'OUTPUT_UNWRITABLE',
          `输出目录不可用（${outputCheck.detail}）：${outputDir}`
        );
      }

      if (!this._envMatchesCurrent()) {
        const message =
          this.env.status === 'checking'
            ? '本地环境检查尚未完成，请稍候。'
            : this.env.status === 'error' && this.env.message
              ? this.env.message
              : '本地环境尚未就绪，请先在设置中检查环境。';
        throw new AppError('ENVIRONMENT_NOT_READY', message);
      }

      const conflicts = findExistingOutputFiles(
        outputDir,
        audioPath,
        requestedOptions.outputFormat,
        this.fs
      );
      if (conflicts.length > 0 && payload.overwrite !== true) {
        return {
          ok: false,
          code: 'OUTPUT_CONFLICT',
          conflicts,
          error: '输出目录中已存在同名结果文件，继续将覆盖它们。',
          state: this._snapshot(false),
        };
      }

      const modelSelection = await this._resolveModelSelection(requestedOptions);
      const options = { ...requestedOptions, model: modelSelection.model };
      const args = buildCliArgs({ audioPath, outputDir, options });
      this._launchTask({
        audioPath,
        audioName: this.audioSelection.name,
        outputDir,
        outputIsDefault: this.outputSelection.isDefault,
        options,
        modelSelection,
        args,
      });
      return { ok: true, state: this._snapshot(false) };
    } catch (error) {
      return this._errorResult(error);
    }
  }

  _appendLog(stream, text, options = {}) {
    const normalizedStream = stream === 'stderr' || stream === 'system' ? stream : 'stdout';
    const rawText = String(text);
    const entry = {
      stream: normalizedStream,
      text: truncateText(rawText, LIMITS.logLineLength),
    };
    this._writeLogForEntry(normalizedStream, rawText, options);
    this.logs.push(entry);
    if (this.logs.length > LIMITS.logLines) {
      this.logs.splice(0, this.logs.length - LIMITS.logLines);
    }
    // Batch per tick: bulk CLI output (e.g. per-segment transcripts) would
    // otherwise emit one IPC message per line. The UI accepts arrays too.
    this.pendingLogEntries.push(entry);
    if (this.pendingLogFlushScheduled) return;
    this.pendingLogFlushScheduled = true;
    setImmediate(() => {
      this.pendingLogFlushScheduled = false;
      this._flushPendingLogs();
    });
  }

  _flushPendingLogs() {
    if (this.pendingLogEntries.length === 0) return;
    const entries = this.pendingLogEntries;
    this.pendingLogEntries = [];
    this.broadcast.log(entries);
  }

  _writeLogForEntry(stream, text, options = {}) {
    if (stream === 'stdout') {
      this._writeLog('info', 'cli', text);
      return;
    }
    if (stream === 'stderr') {
      this._writeLog('warn', 'cli', text);
      return;
    }
    this._writeLog(options.level || 'info', options.scope || 'task', text);
  }

  _appendLiveTranscript(run, segment) {
    const previous =
      this.task.outputText && this.task.outputText.source === 'live'
        ? this.task.outputText
        : null;
    const text = previous && previous.text ? `${previous.text}\n${segment}` : segment;
    const lineCount =
      previous && Number.isFinite(previous.lineCount) ? previous.lineCount + 1 : 1;
    this.task.outputText = {
      available: true,
      source: 'live',
      complete: false,
      path: resolveOutputTextPath(run.audioPath, run.outputDir),
      text,
      lineCount,
      sizeBytes: null,
      truncated: false,
      error: null,
    };
  }

  _readFinalOutputText(audioPath, outputDir) {
    const txtPath = resolveOutputTextPath(audioPath, outputDir);
    const failure = (message) => ({
      available: false,
      source: 'file',
      complete: true,
      path: txtPath,
      text: '',
      lineCount: 0,
      sizeBytes: null,
      truncated: false,
      error: message,
    });

    let stats;
    try {
      stats = this.fs.statSync(txtPath);
    } catch (error) {
      if (error && error.code === 'ENOENT') {
        return failure(`未找到 TXT 输出文件：${txtPath}`);
      }
      if (error && (error.code === 'EACCES' || error.code === 'EPERM')) {
        return failure(`没有权限访问 TXT 输出文件：${txtPath}`);
      }
      return failure(`无法访问 TXT 输出文件：${txtPath}（${formatError(error)}）`);
    }
    if (!stats || typeof stats.isFile !== 'function' || !stats.isFile()) {
      return failure(`TXT 输出路径不是普通文件：${txtPath}`);
    }

    const maxBytes = LIMITS.outputTextMaxBytes;
    const truncated = stats.size > maxBytes;
    const bytesToRead = Math.max(0, Math.min(stats.size, maxBytes));
    let buffer = Buffer.alloc(0);
    try {
      if (bytesToRead > 0) {
        const chunk = Buffer.allocUnsafe(bytesToRead);
        const fd = this.fs.openSync(txtPath, 'r');
        let total = 0;
        try {
          while (total < bytesToRead) {
            const bytesRead = this.fs.readSync(fd, chunk, total, bytesToRead - total, total);
            if (!bytesRead) break;
            total += bytesRead;
          }
        } finally {
          try {
            this.fs.closeSync(fd);
          } catch {
            // Ignore close errors after a read failure; the original error is reported.
          }
        }
        buffer = chunk.subarray(0, total);
      }
    } catch (error) {
      if (error && (error.code === 'EACCES' || error.code === 'EPERM')) {
        return failure(`没有权限读取 TXT 输出文件：${txtPath}`);
      }
      return failure(`无法读取 TXT 输出文件：${txtPath}（${formatError(error)}）`);
    }

    const usable = truncated ? buffer.subarray(0, trimIncompleteUtf8Tail(buffer)) : buffer;
    let text = usable.toString('utf8');
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    text = text.replace(/\r\n?/g, '\n');
    return {
      available: true,
      source: 'file',
      complete: true,
      path: txtPath,
      text,
      lineCount: countNormalizedLines(text),
      sizeBytes: stats.size,
      truncated,
      error: null,
    };
  }

  _launchTask({
    audioPath,
    audioName,
    outputDir,
    outputIsDefault,
    options,
    modelSelection,
    args,
  }) {
    // Deliver anything still pending from a previous run before the reset.
    this._flushPendingLogs();
    this.pendingLogEntries = [];
    this.pendingLogFlushScheduled = false;
    this.logs = [];
    this.broadcast.logsReset();
    this.task = {
      ...createIdleTask(),
      status: 'starting',
      startedAt: this.now(),
      audioName,
      output: {
        path: outputDir,
        isDefault: outputIsDefault,
        format: options.outputFormat,
        model: options.model,
      },
    };
    this.lastOutputDir = outputDir;

    if (modelSelection && modelSelection.auto) {
      this._appendLog(
        'system',
        `自动选择模型：${options.model}（${modelSelection.reason || '根据当前硬件配置'}）`
      );
    }
    this._appendLog(
      'system',
      `开始转写：${audioName} → ${outputDir}（模型 ${options.model}，格式 ${options.outputFormat}）`
    );
    this._appendLog('system', `执行命令：${this.resolvedPython.path} ${args.join(' ')}`);
    this._emitState();

    let child;
    try {
      child = this.spawnImpl(this.resolvedPython.path, args, {
        cwd: this.projectRoot,
        env: buildTaskEnvironment(this.envVars),
        windowsHide: true,
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: this.platform !== 'win32',
      });
    } catch (error) {
      this._finishLaunchFailure(error);
      return;
    }

    const run = {
      child,
      args,
      options,
      audioPath,
      outputDir,
      stoppingRequested: false,
      killSent: false,
      finished: false,
      finalizing: false,
      spawned: false,
      startTimer: null,
      forceKillTimer: null,
      lineBuffers: { stdout: '', stderr: '' },
      decoders: {
        stdout: new StringDecoder('utf8'),
        stderr: new StringDecoder('utf8'),
      },
      donePromise: null,
      resolveDone: null,
    };
    run.donePromise = new Promise((resolve) => {
      run.resolveDone = resolve;
    });

    this.run = run;
    this._wireChild(run);
  }

  _finishLaunchFailure(error) {
    const message = describeSpawnError(error, this.resolvedPython.path);
    this.task.status = 'failed';
    this.task.phase = null;
    this.task.progress = null;
    this.task.finishedAt = this.now();
    this.task.error = message;
    this._appendLog('system', `启动失败：${message}`, { level: 'error' });
    this.run = null;
    this._flushPendingLogs();
    this._emitState();
  }

  _wireChild(run) {
    const { child } = run;

    if (child.stdout && typeof child.stdout.on === 'function') {
      child.stdout.on('data', (chunk) => this._consumeChunk(run, 'stdout', chunk));
    }
    if (child.stderr && typeof child.stderr.on === 'function') {
      child.stderr.on('data', (chunk) => this._consumeChunk(run, 'stderr', chunk));
    }

    child.on('spawn', () => {
      run.spawned = true;
      if (this.run !== run || run.finished) return;
      if (run.stoppingRequested) {
        this._requestKill(run);
        return;
      }
      run.startTimer = setTimeout(() => {
        run.startTimer = null;
        if (this.run === run && !run.finished && this.task.status === 'starting') {
          this.task.status = 'running';
          this.task.phase = 'processing';
          this._emitState();
        }
      }, STARTUP_TRANSITION_MS);
      if (run.startTimer.unref) run.startTimer.unref();
    });

    child.on('error', (error) => {
      if (run.finished) return;
      if (!run.spawned) {
        this._finalizeRun(run, { code: null, signal: null, spawnError: error });
        return;
      }
      this._appendLog('system', `子进程警告：${error && error.message ? error.message : '未知错误'}`, {
        level: 'warn',
      });
    });

    child.on('close', (code, signal) => {
      if (run.finished) return;
      if (!run.spawned && child.pid === undefined) {
        this._finalizeRun(run, {
          code,
          signal,
          spawnError: new Error('进程未能启动'),
        });
        return;
      }
      this._finalizeRun(run, { code, signal, spawnError: null });
    });
  }

  _consumeChunk(run, stream, chunk) {
    if (this.run !== run || run.finished) return;
    let text;
    try {
      text = run.decoders[stream].write(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8'));
    } catch {
      return;
    }
    const combined = run.lineBuffers[stream] + text;
    const parts = combined.split(/\r\n|\n|\r/);
    run.lineBuffers[stream] = parts.pop() || '';

    for (const line of parts) {
      this._handleRunLine(run, stream, line, false);
    }

    // Bound buffering if a child emits an endless line without a terminator.
    const pendingLimit = LIMITS.logLineLength * 4;
    if (run.lineBuffers[stream].length > pendingLimit) {
      const oversized = run.lineBuffers[stream];
      run.lineBuffers[stream] = '';
      this._handleRunLine(run, stream, oversized, false);
    }
  }

  _startPhaseProgress(phase) {
    const timestamp = this.now();
    this.task.progress = {
      percent: null,
      phase: phase || null,
      stageStartedAt: timestamp,
      updatedAt: timestamp,
    };
  }

  _handleRunLine(run, stream, rawLine, finalizing) {
    const line = rawLine.replace(/\r+$/, '');
    if (!line.trim()) return;
    if (!finalizing && this.run !== run) return;

    let phaseChanged = false;
    if (!finalizing && !run.finalizing) {
      if (this.task.status === 'starting') {
        if (run.startTimer) {
          clearTimeout(run.startTimer);
          run.startTimer = null;
        }
        this.task.status = 'running';
        this.task.phase = inferPhase(line, 'processing');
        phaseChanged = true;
      } else if (this.task.status === 'running') {
        const nextPhase = inferPhase(line, this.task.phase || 'processing');
        if (nextPhase !== this.task.phase) {
          this.task.phase = nextPhase;
          phaseChanged = true;
        }
      }
    }

    if (phaseChanged) {
      // A new stage restarts the stage clock and invalidates the previous
      // stage's percentage so transcription 90% never carries into alignment.
      this._startPhaseProgress(this.task.phase);
      this._writeLog('debug', 'task', `任务阶段：${this.task.phase || 'unknown'}`);
    }

    const progressPercent = parseProgressLine(line);
    if (progressPercent !== null) {
      // Progress lines never enter the log buffer. Only transcribing/aligning
      // emit real percentages; other stages stay indeterminate.
      if (
        !finalizing &&
        !run.finalizing &&
        this.task.status === 'running' &&
        (this.task.phase === 'transcribing' || this.task.phase === 'aligning')
      ) {
        const timestamp = this.now();
        const existing = this.task.progress;
        const samePhase = existing && existing.phase === this.task.phase;
        const stageStartedAt =
          samePhase && typeof existing.stageStartedAt === 'number'
            ? existing.stageStartedAt
            : timestamp;
        this.task.progress = {
          percent: progressPercent,
          phase: this.task.phase,
          stageStartedAt,
          updatedAt: timestamp,
        };
        this._emitState();
      } else if (phaseChanged) {
        this._emitState();
      }
      return;
    }

    let outputChanged = false;
    if (isTxtOutputFormat(run.options && run.options.outputFormat)) {
      const segment = parseTranscriptLine(line);
      if (segment !== null) {
        this._appendLiveTranscript(run, segment);
        outputChanged = true;
      }
    }

    this._appendLog(stream, line);
    if (phaseChanged || outputChanged) this._emitState();
  }

  _flushRunBuffers(run) {
    for (const stream of ['stdout', 'stderr']) {
      let tail = '';
      try {
        tail = run.decoders[stream].end();
      } catch {
        tail = '';
      }
      const pending = run.lineBuffers[stream] + tail;
      run.lineBuffers[stream] = '';
      if (!pending) continue;
      const parts = pending.split(/\r\n|\n|\r/);
      for (const line of parts) {
        this._handleRunLine(run, stream, line, true);
      }
    }
  }

  _requestKill(run) {
    if (run.killSent || run.finished) return;
    const pid = run.child && run.child.pid;
    if (!Number.isInteger(pid) || pid <= 0) return;
    run.killSent = true;

    try {
      this.killProcessTree(pid, run.child);
    } catch (error) {
      this._appendLog(
        'system',
        `终止进程时出错：${error && error.message ? error.message : '未知错误'}`,
        { level: 'warn' }
      );
    }

    run.forceKillTimer = setTimeout(() => {
      run.forceKillTimer = null;
      if (run.finished) return;
      try {
        this.forceKillProcessTree(pid, run.child);
      } catch {
        // The process may have exited between the check and the forced kill.
      }
    }, FORCE_KILL_DELAY_MS);
    if (run.forceKillTimer.unref) run.forceKillTimer.unref();
  }

  stopTask() {
    const run = this.run;
    if (!run || !this.isTaskActive()) {
      return Promise.resolve({
        ok: false,
        code: 'NO_ACTIVE_TASK',
        error: '当前没有正在运行的任务。',
        state: this._snapshot(false),
      });
    }

    if (!run.stoppingRequested) {
      run.stoppingRequested = true;
      this.task.status = 'stopping';
      this.task.phase = null;
      this.task.progress = null;
      this._appendLog('system', '正在停止任务并终止 Python / ffmpeg 子进程…', {
        level: 'warn',
      });
      this._emitState();
      this._requestKill(run);
    }

    // If neither kill attempt ends the process, report honestly instead of
    // leaving the renderer waiting forever; the task stays in "stopping" and
    // a later close event still finalizes it.
    return Promise.race([
      run.donePromise.then(() => ({ timedOut: false })),
      new Promise((resolve) => {
        const timer = setTimeout(() => resolve({ timedOut: true }), this.stopTimeoutMs);
        if (timer.unref) timer.unref();
      }),
    ]).then((outcome) => {
      if (outcome && outcome.timedOut) {
        this._writeLog('warn', 'task', '停止任务超时：无法确认子进程已退出。');
        return {
          ok: false,
          code: 'STOP_TIMEOUT',
          error: '无法确认子进程已退出，任务仍在停止中。请稍候；必要时关闭窗口并选择“停止任务并关闭”。',
          state: this._snapshot(false),
        };
      }
      return { ok: true, state: this._snapshot(false) };
    });
  }

  /**
   * Last-resort termination for application quit (e.g. OS shutdown), where the
   * interactive close prompt cannot run. Forces the process tree down without
   * waiting; a subsequent close event still finalizes the task state.
   */
  abortTask() {
    const run = this.run;
    if (!run || !this.isTaskActive()) return false;

    run.stoppingRequested = true;
    this.task.status = 'stopping';
    this.task.phase = null;
    this.task.progress = null;
    this._appendLog('system', '应用即将退出，正在强制终止子进程…', { level: 'warn' });

    const pid = run.child && run.child.pid;
    if (Number.isInteger(pid) && pid > 0) {
      run.killSent = true;
      try {
        this.forceKillProcessTree(pid, run.child);
      } catch {
        // Nothing more can be done during quit.
      }
    }
    // Without a pid the process has not spawned yet; the spawn handler
    // observes stoppingRequested and kills immediately once it exists.
    return true;
  }

  _finalizeRun(run, { code, signal, spawnError }) {
    if (run.finished) return;
    run.finished = true;
    run.finalizing = true;

    if (run.startTimer) {
      clearTimeout(run.startTimer);
      run.startTimer = null;
    }
    if (run.forceKillTimer) {
      clearTimeout(run.forceKillTimer);
      run.forceKillTimer = null;
    }

    if (!spawnError) this._flushRunBuffers(run);

    this.task.finishedAt = this.now();
    this.task.exitCode = typeof code === 'number' ? code : null;
    this.task.signal = signal || null;

    if (spawnError) {
      const message = describeSpawnError(spawnError, this.resolvedPython.path);
      this.task.status = 'failed';
      this.task.phase = null;
      this.task.progress = null;
      this.task.error = message;
      this._appendLog('system', `启动失败：${message}`, { level: 'error' });
    } else if (run.stoppingRequested) {
      this.task.status = 'stopped';
      this.task.phase = null;
      this.task.progress = null;
      this.task.error = null;
      this._appendLog('system', '任务已停止。输出文件可能不完整，请检查输出目录。', {
        level: 'warn',
      });
    } else if (code === 0) {
      const existing = expectedOutputFiles(run.audioPath, run.options.outputFormat).filter(
        (name) => {
          try {
            return this.fs.statSync(path.join(run.outputDir, name)).isFile();
          } catch {
            return false;
          }
        }
      );
      this.task.status = 'succeeded';
      this.task.phase = null;
      this.task.progress = null;
      this.task.error = null;
      this.task.createdFiles = existing;
      this.task.outputText = isTxtOutputFormat(run.options && run.options.outputFormat)
        ? this._readFinalOutputText(run.audioPath, run.outputDir)
        : null;
      this._appendLog(
        'system',
        existing.length > 0
          ? `转写完成（退出码 0），已生成：${existing.join('、')}。`
          : '转写完成（退出码 0），但未检测到预期输出文件，请检查输出目录。',
        { level: 'info' }
      );
    } else {
      const detail = extractErrorDetail(this.logs);
      const reason =
        typeof code === 'number'
          ? `退出码 ${code}`
          : signal
            ? `信号 ${signal}`
            : '未知退出状态';
      const message = `WhisperX 运行失败（${reason}）：${detail}`;
      this.task.status = 'failed';
      this.task.phase = null;
      this.task.progress = null;
      this.task.error = message;
      this._appendLog('system', message, { level: 'error' });
    }

    if (this.run === run) this.run = null;
    // Deliver pending lines (including the final status line above) before
    // resolving stopTask waiters so callers never observe logs before the
    // terminal state they belong to.
    this._flushPendingLogs();
    this._emitState();
    if (typeof run.resolveDone === 'function') run.resolveDone();
  }

  // ---------------------------------------------------------------------------
  // Results

  async openOutputDir() {
    if (!this.lastOutputDir) {
      return {
        ok: false,
        code: 'NO_OUTPUT',
        error: '还没有可打开的输出目录。',
        state: this._snapshot(false),
      };
    }
    if (!OPENABLE_STATUSES.has(this.task.status)) {
      return {
        ok: false,
        code: 'NO_RESULT',
        error: '任务完成后才能打开输出目录。',
        state: this._snapshot(false),
      };
    }

    try {
      const stats = this.fs.statSync(this.lastOutputDir);
      if (!stats.isDirectory()) throw new Error('not a directory');
    } catch {
      return {
        ok: false,
        code: 'OUTPUT_MISSING',
        error: `输出目录不存在：${this.lastOutputDir}`,
        state: this._snapshot(false),
      };
    }

    try {
      const errorMessage = await this.shell.openPath(this.lastOutputDir);
      if (errorMessage) {
        return {
          ok: false,
          code: 'OPEN_FAILED',
          error: `无法打开输出目录：${errorMessage}`,
          state: this._snapshot(false),
        };
      }
    } catch (error) {
      return {
        ok: false,
        code: 'OPEN_FAILED',
        error: `无法打开输出目录：${error && error.message ? error.message : '未知错误'}`,
        state: this._snapshot(false),
      };
    }

    return { ok: true, state: this._snapshot(false) };
  }
}

module.exports = {
  AppController,
  checkWritableDirectory,
  readFileProblem,
  createIdleTask,
};
