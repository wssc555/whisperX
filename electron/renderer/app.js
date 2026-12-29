(() => {
  'use strict';

  const api = window.whisperx;

  const PHASE_LABELS = Object.freeze({
    starting: '启动中',
    processing: '正在处理',
    loading: '正在加载模型',
    transcribing: '转写中',
    aligning: '对齐中',
    diarizing: '说话人分离中',
  });

  const ACTIVE_STATUSES = new Set(['starting', 'running', 'stopping']);
  const LOG_STREAMS = new Set(['stdout', 'stderr', 'system']);

  const $ = (id) => document.getElementById(id);

  const els = {
    btnOpenSettings: $('btn-open-settings'),
    btnMonitorToggle: $('btn-monitor-toggle'),
    envBanner: $('env-banner'),
    envSummary: $('env-summary'),
    envDetail: $('env-detail'),
    btnEnvRetry: $('btn-env-retry'),
    btnEnvSettings: $('btn-env-settings'),

    btnSelectAudio: $('btn-select-audio'),
    audioPickerTitle: $('audio-picker-title'),
    audioPickerCta: $('audio-picker-cta'),
    audioEmpty: $('audio-empty'),
    audioSelected: $('audio-selected'),
    audioName: $('audio-name'),
    audioSize: $('audio-size'),
    audioDir: $('audio-dir'),
    audioFullPath: $('audio-full-path'),
    btnChangeAudio: $('btn-change-audio'),

    optLanguage: $('opt-language'),
    optModel: $('opt-model'),
    modelHint: $('model-hint'),
    optDevice: $('opt-device'),
    optFormat: $('opt-format'),
    optFastAlign: $('opt-fast-align'),
    optDiarize: $('opt-diarize'),
    speakerSettings: $('speaker-settings'),
    optMinSpeakers: $('opt-min-speakers'),
    optMaxSpeakers: $('opt-max-speakers'),
    speakerError: $('speaker-error'),

    outputPath: $('output-path'),
    outputPathText: $('output-path-text'),
    outputBadge: $('output-badge'),
    btnSelectOutput: $('btn-select-output'),
    btnResetOutput: $('btn-reset-output'),
    outputError: $('output-error'),

    startHint: $('start-hint'),
    btnStart: $('btn-start'),
    btnStartLabel: $('btn-start-label'),
    btnStop: $('btn-stop'),
    btnStopLabel: $('btn-stop-label'),

    statusPill: $('status-pill'),
    statusLabel: $('status-label'),
    taskElapsed: $('task-elapsed'),
    progress: $('progress'),
    resultBanner: $('result-banner'),
    resultTitle: $('result-title'),
    resultMessage: $('result-message'),
    resultFiles: $('result-files'),
    resultOutput: $('result-output'),
    resultOutputPath: $('result-output-path'),
    btnOpenOutput: $('btn-open-output'),
    btnOpenOutputLabel: $('btn-open-output-label'),

    logCount: $('log-count'),
    logView: $('log-view'),
    logEmpty: $('log-empty'),
    logLines: $('log-lines'),

    parsedOutputSection: $('parsed-output-section'),
    parsedOutputTitle: $('parsed-output-title'),
    parsedOutputMeta: $('parsed-output-meta'),
    parsedOutputView: $('parsed-output-view'),
    parsedOutputEmpty: $('parsed-output-empty'),
    parsedOutputText: $('parsed-output-text'),

    settingsDialog: $('settings-dialog'),
    btnSettingsCloseX: $('btn-settings-close-x'),
    btnSettingsDone: $('btn-settings-done'),
    settingsTabs: Array.from(document.querySelectorAll('[data-settings-tab]')),
    settingsPanels: Array.from(document.querySelectorAll('[data-settings-panel]')),
    optMonitorEnabled: $('opt-monitor-enabled'),
    settingsLogDir: $('settings-log-dir'),
    settingsLogDirBadge: $('settings-log-dir-badge'),
    btnChooseLogDir: $('btn-choose-log-dir'),
    btnResetLogDir: $('btn-reset-log-dir'),
    settingsLogFile: $('settings-log-file'),
    optLogLevel: $('opt-log-level'),
    logSettingsError: $('log-settings-error'),
    logWriteError: $('log-write-error'),
    btnRunDiagnostics: $('btn-run-diagnostics'),
    diagnosticsError: $('diagnostics-error'),
    diagnosticsResults: $('diagnostics-results'),
    diagnosticsSummary: $('diagnostics-summary'),
    diagnosticsList: $('diagnostics-list'),
    aboutAppName: $('about-app-name'),
    aboutAppVersion: $('about-app-version'),
    aboutElectronVersion: $('about-electron-version'),
    aboutNodeVersion: $('about-node-version'),
    aboutChromeVersion: $('about-chrome-version'),
    aboutPythonVersion: $('about-python-version'),
    aboutWhisperxVersion: $('about-whisperx-version'),
    settingsEnvPill: $('settings-env-pill'),
    btnCheckEnv: $('btn-check-env'),
    envCheckPython: $('env-check-python'),
    envCheckPythonDetail: $('env-check-python-detail'),
    envCheckWhisperx: $('env-check-whisperx'),
    envCheckWhisperxDetail: $('env-check-whisperx-detail'),
    envCheckFfmpeg: $('env-check-ffmpeg'),
    envCheckFfmpegDetail: $('env-check-ffmpeg-detail'),
    settingsPythonPath: $('settings-python-path'),
    settingsPythonSource: $('settings-python-source'),
    btnChoosePython: $('btn-choose-python'),
    btnResetPython: $('btn-reset-python'),
    settingsError: $('settings-error'),

    monitorPanel: $('monitor-panel'),
    btnMonitorCollapse: $('btn-monitor-collapse'),
    monitorSummary: $('monitor-summary'),
    monitorDetails: $('monitor-details'),
    monitorCpu: $('monitor-cpu'),
    monitorMemory: $('monitor-memory'),
    monitorMemoryBar: $('monitor-memory-bar'),
    monitorGpu: $('monitor-gpu'),
    monitorVram: $('monitor-vram'),
    monitorVramBar: $('monitor-vram-bar'),

    conflictDialog: $('conflict-dialog'),
    conflictList: $('conflict-list'),
    btnConflictCancel: $('btn-conflict-cancel'),
    btnConflictConfirm: $('btn-conflict-confirm'),

    toastRegion: $('toast-region'),
  };

  const runtime = {
    snapshot: null,
    revision: -1,
    catalogReady: false,
    logLimit: 1000,
    logs: [],
    logEventsSeen: false,
    lastAudioId: null,
    pendingConflictPayload: null,
    conflictBusy: false,
    parsedOutputKey: null,
    local: {
      starting: false,
      stopping: false,
      envBusy: false,
      settingsBusy: false,
      openBusy: false,
      monitorBusy: false,
      diagnosticsBusy: false,
      logBusy: false,
      audioBusy: false,
      outputBusy: false,
      outputAction: null,
      logAction: null,
      settingsAction: null,
    },
    settingsReturnFocus: null,
    settingsError: '',
    logSettingsError: '',
    settingsTab: 'general',
    diagnostics: null,
    diagnosticsError: '',
    monitor: null,
    monitorCollapsed: false,
  };
  const SETTINGS_TABS = new Set(['general', 'environment', 'about']);

  // ---------------------------------------------------------------------------
  // Small formatting helpers

  function pad2(value) {
    return String(value).padStart(2, '0');
  }

  function formatBytes(bytes) {
    if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '';
    if (bytes === 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let value = bytes;
    let unitIndex = 0;
    while (value >= 1024 && unitIndex < units.length - 1) {
      value /= 1024;
      unitIndex += 1;
    }
    if (unitIndex === 0) return `${Math.round(value)} ${units[unitIndex]}`;
    const digits = value >= 100 ? 0 : value >= 10 ? 1 : 2;
    return `${value.toFixed(digits)} ${units[unitIndex]}`;
  }

  function formatClock(ms) {
    const total = Math.max(0, Math.floor(ms / 1000));
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const seconds = total % 60;
    if (hours > 0) return `${hours}:${pad2(minutes)}:${pad2(seconds)}`;
    return `${pad2(minutes)}:${pad2(seconds)}`;
  }

  function formatDurationHuman(ms) {
    if (typeof ms !== 'number' || !Number.isFinite(ms)) return '0 秒';
    const seconds = Math.max(0, Math.round(ms / 1000));
    if (seconds < 60) return `${seconds} 秒`;
    const minutes = Math.floor(seconds / 60);
    const restSeconds = seconds % 60;
    if (minutes < 60) {
      return restSeconds > 0 ? `${minutes} 分 ${restSeconds} 秒` : `${minutes} 分`;
    }
    const hours = Math.floor(minutes / 60);
    const restMinutes = minutes % 60;
    return restMinutes > 0 ? `${hours} 小时 ${restMinutes} 分` : `${hours} 小时`;
  }

  function isActiveStatus(status) {
    return ACTIVE_STATUSES.has(status);
  }

  function isTaskActive(snapshot) {
    return Boolean(snapshot && snapshot.task && isActiveStatus(snapshot.task.status));
  }

  function clampPercent(value) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return null;
    return Math.min(100, Math.max(0, value));
  }

  function getTaskProgressPercent(task) {
    if (!task || task.status !== 'running') return null;
    if (task.phase !== 'transcribing' && task.phase !== 'aligning') return null;
    const progress = task.progress;
    if (!progress || typeof progress !== 'object') return null;
    if (progress.phase && progress.phase !== task.phase) return null;
    return clampPercent(progress.percent);
  }

  function estimateRemainingMs(task, now) {
    const percent = getTaskProgressPercent(task);
    if (percent === null || percent < 1) return null;
    const progress = task.progress;
    const updatedAt =
      typeof progress.updatedAt === 'number' && Number.isFinite(progress.updatedAt)
        ? progress.updatedAt
        : null;
    if (updatedAt === null) return null;
    // ETA is only meaningful while progress lines are fresh (<= 15s old).
    if (now - updatedAt > 15000) return null;
    const stageStartedAt =
      typeof progress.stageStartedAt === 'number' && Number.isFinite(progress.stageStartedAt)
        ? progress.stageStartedAt
        : null;
    if (stageStartedAt === null) return null;
    const stageElapsed = Math.max(0, now - stageStartedAt);
    const remaining = (stageElapsed * (100 - percent)) / percent;
    if (!Number.isFinite(remaining)) return null;
    return Math.max(0, remaining);
  }

  function formatPercent(value) {
    const percent = clampPercent(value);
    return percent === null ? '—' : `${Math.round(percent)}%`;
  }

  function formatMiB(mib) {
    if (typeof mib !== 'number' || !Number.isFinite(mib) || mib < 0) return '';
    return formatBytes(mib * 1024 * 1024);
  }

  function formatVramMiB(mib) {
    if (typeof mib !== 'number' || !Number.isFinite(mib) || mib <= 0) return '';
    const gib = mib / 1024;
    const rounded = Number.isInteger(gib) ? gib : Number(gib.toFixed(1));
    return `${rounded} GB`;
  }

  // ---------------------------------------------------------------------------
  // Toasts and settings errors

  function showToast(message, tone = 'error') {
    if (!message) return;
    const toast = document.createElement('div');
    toast.className = 'toast';
    toast.dataset.tone = tone;
    toast.setAttribute('role', tone === 'error' ? 'alert' : 'status');
    toast.title = '点击关闭';
    toast.textContent = message;
    toast.addEventListener('click', () => toast.remove());
    while (els.toastRegion.childElementCount >= 4) {
      els.toastRegion.firstElementChild.remove();
    }
    els.toastRegion.append(toast);
    window.setTimeout(() => {
      toast.remove();
    }, 6500);
  }

  function setSettingsError(message) {
    runtime.settingsError = message || '';
    els.settingsError.textContent = runtime.settingsError;
    els.settingsError.hidden = !runtime.settingsError;
  }

  function setLogSettingsError(message) {
    runtime.logSettingsError = message || '';
    els.logSettingsError.textContent = runtime.logSettingsError;
    els.logSettingsError.hidden = !runtime.logSettingsError;
  }

  function setButtonBusy(button, busy) {
    if (!button) return;
    const active = Boolean(busy);
    button.setAttribute('aria-busy', active ? 'true' : 'false');
    if (active) button.dataset.busy = 'true';
    else delete button.dataset.busy;
  }

  // ---------------------------------------------------------------------------
  // Logs

  function isLogNearBottom() {
    return (
      els.logView.scrollHeight - els.logView.scrollTop - els.logView.clientHeight < 48
    );
  }

  function updateLogCount() {
    const count = runtime.logs.length;
    if (count === 0) {
      els.logCount.textContent = '0 行';
    } else if (count >= runtime.logLimit) {
      els.logCount.textContent = `最近 ${count} 行`;
    } else {
      els.logCount.textContent = `${count} 行`;
    }
  }

  function clearLogDom() {
    els.logLines.replaceChildren();
    els.logEmpty.hidden = false;
    els.logView.dataset.state = 'empty';
    els.logView.scrollTop = 0;
    updateLogCount();
  }

  function resetLogs() {
    runtime.logEventsSeen = true;
    runtime.logs = [];
    clearLogDom();
  }

  function appendLogEntries(entries, options = {}) {
    if (!Array.isArray(entries) || entries.length === 0) return;
    runtime.logEventsSeen = true;
    const nearBottom = isLogNearBottom();
    const fragment = document.createDocumentFragment();
    let appended = 0;

    for (const entry of entries) {
      if (!entry || typeof entry.text !== 'string') continue;
      const stream = LOG_STREAMS.has(entry.stream) ? entry.stream : 'stdout';
      runtime.logs.push({ stream, text: entry.text });

      const row = document.createElement('div');
      row.className = 'log-line';
      row.dataset.stream = stream;

      const mark = document.createElement('span');
      mark.className = 'log-mark';
      mark.setAttribute('aria-hidden', 'true');
      mark.textContent = stream === 'system' ? '›' : stream === 'stderr' ? '!' : '·';

      const text = document.createElement('span');
      text.className = 'log-text';
      text.textContent = entry.text;

      row.append(mark, text);
      fragment.append(row);
      appended += 1;
    }

    if (appended === 0) return;
    els.logLines.append(fragment);

    while (runtime.logs.length > runtime.logLimit) runtime.logs.shift();
    while (els.logLines.childElementCount > runtime.logLimit) {
      els.logLines.firstElementChild.remove();
    }

    els.logEmpty.hidden = runtime.logs.length > 0;
    els.logView.dataset.state = runtime.logs.length > 0 ? 'has-logs' : 'empty';
    updateLogCount();

    if (options.forceScroll || nearBottom) {
      els.logView.scrollTop = els.logView.scrollHeight;
    }
  }

  function setLogsSnapshot(logs) {
    runtime.logs = [];
    clearLogDom();
    const entries = Array.isArray(logs) ? logs.slice(-runtime.logLimit) : [];
    appendLogEntries(entries, { forceScroll: true });
  }

  // ---------------------------------------------------------------------------
  // Catalog setup

  function fillSelect(select, items, value) {
    const fragment = document.createDocumentFragment();
    for (const item of items) {
      const option = document.createElement('option');
      option.value = item.value;
      option.textContent = item.label;
      fragment.append(option);
    }
    select.replaceChildren(fragment);
    if (value !== undefined && value !== null) select.value = value;
  }

  function setupCatalog(catalog) {
    if (runtime.catalogReady || !catalog) return;
    const defaults = catalog.defaults || {};
    if (catalog.limits && typeof catalog.limits.logLines === 'number') {
      runtime.logLimit = Math.max(50, catalog.limits.logLines);
    }

    fillSelect(els.optLanguage, catalog.languages || [], defaults.language || 'auto');
    fillSelect(els.optModel, catalog.models || [], defaults.model || 'small');
    fillSelect(els.optDevice, catalog.devices || [], defaults.device || 'auto');
    fillSelect(els.optFormat, catalog.formats || [], defaults.outputFormat || 'all');
    fillSelect(els.optLogLevel, catalog.logLevels || [], 'info');

    els.optFastAlign.checked = defaults.fastAlign !== false;
    els.optDiarize.checked = Boolean(defaults.diarize);
    els.optMinSpeakers.value =
      typeof defaults.minSpeakers === 'number' ? String(defaults.minSpeakers) : '';
    els.optMaxSpeakers.value =
      typeof defaults.maxSpeakers === 'number' ? String(defaults.maxSpeakers) : '';

    runtime.catalogReady = true;
  }

  // ---------------------------------------------------------------------------
  // State application

  function applyState(next) {
    if (!next || typeof next !== 'object') return;
    if (!runtime.catalogReady && next.catalog) setupCatalog(next.catalog);
    if (typeof next.revision === 'number') {
      if (next.revision < runtime.revision) {
        render();
        return;
      }
      runtime.revision = next.revision;
    }
    runtime.snapshot = next;
    render();
  }

  function applyResultState(result) {
    if (result && result.state) applyState(result.state);
  }

  // ---------------------------------------------------------------------------
  // Render: environment

  function composeEnvDetail(env) {
    const parts = [];
    if (env.python && env.python.ok) {
      parts.push(env.python.version ? `Python ${env.python.version}` : 'Python');
    }
    if (env.whisperx && env.whisperx.ok) {
      parts.push(env.whisperx.version ? `WhisperX ${env.whisperx.version}` : 'WhisperX CLI');
    }
    if (env.ffmpeg && env.ffmpeg.ok) {
      parts.push(env.ffmpeg.version ? `ffmpeg ${env.ffmpeg.version}` : 'ffmpeg');
    }
    return parts.join(' · ');
  }

  function renderEnvironment(env, locked, active) {
    const status = env.status || 'unchecked';
    els.envBanner.dataset.status = status;
    if (status === 'error') {
      els.envDetail.setAttribute('role', 'alert');
    } else {
      els.envDetail.removeAttribute('role');
    }

    if (status === 'checking') {
      els.envSummary.textContent = '正在检查本地环境…';
      els.envDetail.textContent = '正在导入 WhisperX CLI（不会加载模型或下载权重）。';
    } else if (status === 'ok') {
      els.envSummary.textContent = '本地环境已就绪';
      els.envDetail.textContent = composeEnvDetail(env);
    } else if (status === 'error') {
      els.envSummary.textContent = '本地环境需要处理';
      els.envDetail.textContent = env.message || '请检查设置中的 Python 解释器与 ffmpeg。';
    } else {
      els.envSummary.textContent = '尚未检查本地环境';
      els.envDetail.textContent = '';
    }

    const envBusy = Boolean(runtime.local.envBusy || status === 'checking');
    els.btnEnvRetry.hidden = status === 'ok' || status === 'checking' || status === 'error';
    els.btnEnvRetry.textContent = envBusy ? '检查中…' : status === 'unchecked' ? '检查环境' : '重新检查';
    setButtonBusy(els.btnEnvRetry, envBusy);
    els.btnEnvRetry.disabled = Boolean(locked || active || envBusy);

    els.btnEnvSettings.hidden = status !== 'error';
    els.btnEnvSettings.disabled = !runtime.snapshot;
  }

  function setMeter(element, percent) {
    if (!element) return;
    const value = clampPercent(percent);
    if (value === null) element.style.removeProperty('--meter-percent');
    else element.style.setProperty('--meter-percent', `${value}%`);
  }

  function renderMonitor() {
    const snapshot = runtime.snapshot;
    if (!snapshot) {
      els.monitorPanel.hidden = true;
      els.btnMonitorToggle.disabled = true;
      return;
    }

    const settings = snapshot.settings || {};
    const enabled = settings.monitorEnabled !== false;
    els.btnMonitorToggle.disabled = Boolean(runtime.local.monitorBusy);
    els.btnMonitorToggle.setAttribute('aria-pressed', String(enabled));
    els.btnMonitorToggle.dataset.enabled = enabled ? 'true' : 'false';
    const toggleTitle = enabled ? '关闭监控浮框' : '开启监控浮框';
    els.btnMonitorToggle.title = toggleTitle;
    els.btnMonitorToggle.setAttribute('aria-label', toggleTitle);

    els.monitorPanel.hidden = !enabled;
    if (!enabled) return;

    const collapsed = Boolean(runtime.monitorCollapsed);
    els.monitorPanel.dataset.collapsed = collapsed ? 'true' : 'false';
    els.btnMonitorCollapse.setAttribute('aria-expanded', String(!collapsed));
    const collapseLabel = collapsed ? '展开监控浮框' : '折叠监控浮框';
    els.btnMonitorCollapse.title = collapseLabel;
    els.btnMonitorCollapse.setAttribute('aria-label', collapseLabel);
    els.monitorSummary.hidden = !collapsed;
    els.monitorDetails.hidden = collapsed;

    const data = runtime.monitor && typeof runtime.monitor === 'object' ? runtime.monitor : null;
    const hasData = Boolean(data);

    const cpu = data ? clampPercent(data.cpuPercent) : null;
    const memTotal =
      data &&
      typeof data.memTotalBytes === 'number' &&
      Number.isFinite(data.memTotalBytes) &&
      data.memTotalBytes > 0
        ? data.memTotalBytes
        : null;
    const memUsed =
      data &&
      typeof data.memUsedBytes === 'number' &&
      Number.isFinite(data.memUsedBytes) &&
      data.memUsedBytes >= 0
        ? data.memUsedBytes
        : null;
    const memPercent =
      memTotal !== null && memUsed !== null
        ? clampPercent((memUsed / memTotal) * 100)
        : null;
    const cpuText = cpu === null ? '—' : `${Math.round(cpu)}%`;
    const memPercentText = memPercent === null ? '—' : `${Math.round(memPercent)}%`;

    els.monitorSummary.textContent = `CPU ${cpuText} · 内存 ${memPercentText}`;
    els.monitorCpu.textContent = cpuText;
    els.monitorMemory.textContent =
      memTotal !== null && memUsed !== null
        ? `${formatBytes(memUsed)} / ${formatBytes(memTotal)}`
        : '—';
    setMeter(els.monitorMemoryBar, memPercent);

    const gpu = data ? data.gpu : undefined;
    const gpuAvailable = Boolean(
      gpu &&
        typeof gpu === 'object' &&
        gpu.available !== false &&
        typeof gpu.utilPercent === 'number' &&
        Number.isFinite(gpu.utilPercent) &&
        typeof gpu.memUsedMiB === 'number' &&
        Number.isFinite(gpu.memUsedMiB) &&
        typeof gpu.memTotalMiB === 'number' &&
        Number.isFinite(gpu.memTotalMiB) &&
        gpu.memTotalMiB >= 0
    );
    const gpuRow = els.monitorGpu.closest('.monitor-row');
    const vramRow = els.monitorVram.closest('.monitor-row');

    if (!hasData) {
      els.monitorGpu.textContent = '—';
      els.monitorVram.textContent = '—';
      setMeter(els.monitorVramBar, null);
      if (gpuRow) gpuRow.classList.remove('is-unavailable');
      if (vramRow) vramRow.classList.remove('is-unavailable');
    } else if (gpuAvailable) {
      const util = clampPercent(gpu.utilPercent);
      const vramPercent =
        gpu.memTotalMiB > 0
          ? clampPercent((gpu.memUsedMiB / gpu.memTotalMiB) * 100)
          : null;
      els.monitorGpu.textContent = util === null ? '—' : `${Math.round(util)}%`;
      els.monitorVram.textContent = `${formatMiB(gpu.memUsedMiB)} / ${formatMiB(gpu.memTotalMiB)}`;
      setMeter(els.monitorVramBar, vramPercent);
      if (gpuRow) gpuRow.classList.remove('is-unavailable');
      if (vramRow) vramRow.classList.remove('is-unavailable');
    } else {
      els.monitorGpu.textContent = '不可用';
      els.monitorVram.textContent = '不可用';
      setMeter(els.monitorVramBar, 0);
      if (gpuRow) gpuRow.classList.add('is-unavailable');
      if (vramRow) vramRow.classList.add('is-unavailable');
    }
  }

  // ---------------------------------------------------------------------------
  // Render: selection and fields

  function renderAudio(snapshot, locked) {
    const audio = snapshot.audio;
    const busy = Boolean(runtime.local.audioBusy);
    els.audioEmpty.hidden = Boolean(audio);
    els.audioSelected.hidden = !audio;
    els.btnSelectAudio.disabled = Boolean(locked || busy);
    els.btnChangeAudio.disabled = Boolean(locked || busy);
    setButtonBusy(els.btnSelectAudio, busy);
    setButtonBusy(els.btnChangeAudio, busy);
    if (els.audioPickerTitle) {
      els.audioPickerTitle.textContent = busy ? '正在选择音频…' : '选择音频文件';
    }
    if (els.audioPickerCta) {
      els.audioPickerCta.textContent = busy ? '请稍候…' : '浏览…';
    }
    els.btnChangeAudio.textContent = busy ? '正在选择…' : '更换文件';

    if (!audio) return;

    els.audioName.textContent = audio.name || '';
    els.audioName.title = audio.name || '';
    els.audioSize.textContent = formatBytes(audio.sizeBytes);
    els.audioDir.textContent = audio.directory || '';
    els.audioDir.title = audio.directory || '';
    els.audioFullPath.textContent = audio.fullPath || '';

    if (runtime.lastAudioId !== audio.id) {
      runtime.lastAudioId = audio.id;
      const details = els.audioSelected.querySelector('details');
      if (details) details.open = false;
    }
  }

  function renderOutput(snapshot, locked) {
    const audio = snapshot.audio;
    const output = snapshot.output;
    const outputError = snapshot.outputError || '';
    const busy = Boolean(runtime.local.outputBusy);
    const selecting = runtime.local.outputAction === 'select';
    const resetting = runtime.local.outputAction === 'reset';

    els.btnSelectOutput.disabled = Boolean(locked || !audio || busy);
    els.btnResetOutput.disabled = Boolean(locked || !audio || !output || output.isDefault || busy);
    els.btnResetOutput.hidden = !audio || !output || output.isDefault;
    els.btnSelectOutput.textContent = selecting ? '正在选择…' : '更改…';
    els.btnResetOutput.textContent = resetting ? '正在恢复…' : '恢复默认';
    setButtonBusy(els.btnSelectOutput, selecting);
    setButtonBusy(els.btnResetOutput, resetting);

    if (output) {
      els.outputPath.dataset.state = 'ready';
      els.outputPathText.textContent = output.path || '';
      els.outputPath.title = output.path || '';
      els.outputBadge.hidden = false;
      els.outputBadge.textContent = output.isDefault ? '默认' : '自定义';
    } else {
      els.outputPath.dataset.state = 'empty';
      let text = '选择音频后自动使用其所在目录';
      if (audio) text = outputError ? '需要选择可写目录' : '尚未设置输出目录';
      els.outputPathText.textContent = text;
      els.outputPath.title = outputError || text;
      els.outputBadge.hidden = true;
    }

    els.outputError.hidden = !outputError;
    els.outputError.textContent = outputError;
  }

  function renderSelects(locked) {
    els.optLanguage.disabled = locked;
    els.optModel.disabled = locked;
    els.optDevice.disabled = locked;
    els.optFormat.disabled = locked;
    els.optFastAlign.disabled = locked;
    els.optDiarize.disabled = locked;
    const speakersDisabled = locked || !els.optDiarize.checked;
    els.optMinSpeakers.disabled = speakersDisabled;
    els.optMaxSpeakers.disabled = speakersDisabled;
    const fastAlignRow = els.optFastAlign.closest('.switch-row');
    if (fastAlignRow) {
      fastAlignRow.classList.toggle('is-disabled', locked);
    }
    const switchRow = els.optDiarize.closest('.switch-row');
    if (switchRow) {
      switchRow.classList.toggle('is-disabled', locked);
    }
    renderModelHint();
  }

  function renderModelHint() {
    const snapshot = runtime.snapshot;
    const model = els.optModel.value;
    const models =
      snapshot && snapshot.catalog && Array.isArray(snapshot.catalog.models)
        ? snapshot.catalog.models
        : [];
    const selected = models.find((item) => item && item.value === model) || null;

    let text = '';
    if (model === 'auto') {
      text = '自动：根据当前显卡显存与系统内存选择合适模型';
    } else if (selected && typeof selected.vramMiB === 'number' && selected.vramMiB > 0) {
      text = `显存占用约 ${formatVramMiB(selected.vramMiB)}（估算）`;
    }

    els.modelHint.textContent = text;
    els.modelHint.hidden = !text;
  }

  function parseSpeakerField(raw) {
    const text = String(raw === undefined || raw === null ? '' : raw).trim();
    if (text === '') return { empty: true, valid: true, value: null };
    const number = Number(text);
    if (!Number.isFinite(number) || !Number.isInteger(number)) {
      return { empty: false, valid: false, value: null };
    }
    if (number < 1 || number > 99) {
      return { empty: false, valid: false, value: null };
    }
    return { empty: false, valid: true, value: number };
  }

  function validateSpeakerInputs() {
    const enabled = els.optDiarize.checked;
    els.speakerSettings.hidden = !enabled;

    els.optMinSpeakers.classList.remove('input-invalid');
    els.optMaxSpeakers.classList.remove('input-invalid');
    els.optMinSpeakers.setAttribute('aria-invalid', 'false');
    els.optMaxSpeakers.setAttribute('aria-invalid', 'false');

    if (!enabled) {
      els.speakerError.hidden = true;
      els.speakerError.textContent = '';
      return { valid: true, min: null, max: null, error: '' };
    }

    const minResult = parseSpeakerField(els.optMinSpeakers.value);
    const maxResult = parseSpeakerField(els.optMaxSpeakers.value);
    let error = '';

    if (!minResult.valid) {
      els.optMinSpeakers.classList.add('input-invalid');
      error = '最少说话人数必须是 1–99 的整数，或留空。';
    }
    if (!maxResult.valid) {
      els.optMaxSpeakers.classList.add('input-invalid');
      if (!error) error = '最多说话人数必须是 1–99 的整数，或留空。';
    }
    if (!error && minResult.value !== null && maxResult.value !== null && minResult.value > maxResult.value) {
      els.optMinSpeakers.classList.add('input-invalid');
      els.optMaxSpeakers.classList.add('input-invalid');
      error = '最少说话人数不能大于最多说话人数。';
    }

    els.optMinSpeakers.setAttribute(
      'aria-invalid',
      String(els.optMinSpeakers.classList.contains('input-invalid'))
    );
    els.optMaxSpeakers.setAttribute(
      'aria-invalid',
      String(els.optMaxSpeakers.classList.contains('input-invalid'))
    );
    els.speakerError.hidden = !error;
    els.speakerError.textContent = error;

    return {
      valid: Boolean(minResult.valid && maxResult.valid && !error),
      min: minResult.valid ? minResult.value : null,
      max: maxResult.valid ? maxResult.value : null,
      error,
    };
  }

  function readOptions(speakerResult) {
    const diarize = els.optDiarize.checked;
    return {
      model: els.optModel.value,
      language: els.optLanguage.value,
      device: els.optDevice.value,
      outputFormat: els.optFormat.value,
      fastAlign: els.optFastAlign.checked,
      diarize,
      minSpeakers: diarize ? speakerResult.min : null,
      maxSpeakers: diarize ? speakerResult.max : null,
    };
  }

  // ---------------------------------------------------------------------------
  // Render: run state

  function deriveStatus(task, snapshot) {
    const status = task.status || 'idle';
    if (status === 'starting') {
      return { label: PHASE_LABELS.starting, tone: 'accent' };
    }
    if (status === 'running') {
      const phase = task.phase || 'processing';
      let label = PHASE_LABELS[phase] || PHASE_LABELS.processing;
      const percent = getTaskProgressPercent(task);
      if (percent !== null) label = `${label} ${Math.round(percent)}%`;
      return { label, tone: 'accent' };
    }
    if (status === 'stopping') {
      return { label: '正在停止', tone: 'warn' };
    }
    if (status === 'succeeded') {
      return { label: '转写完成', tone: 'success' };
    }
    if (status === 'failed') {
      return { label: '转写失败', tone: 'danger' };
    }
    if (status === 'stopped') {
      return { label: '已停止', tone: 'warn' };
    }
    return snapshot.audio
      ? { label: '准备就绪', tone: 'ready' }
      : { label: '等待选择音频', tone: 'neutral' };
  }

  function renderResultFiles(files) {
    els.resultFiles.replaceChildren();
    for (const name of files) {
      if (typeof name !== 'string' || !name) continue;
      const chip = document.createElement('span');
      chip.className = 'file-chip';
      chip.textContent = name;
      els.resultFiles.append(chip);
    }
  }

  function renderResultBanner(task, active) {
    const status = task.status || 'idle';
    const terminal = status === 'succeeded' || status === 'failed' || status === 'stopped';
    const openBusy = Boolean(runtime.local.openBusy);
    els.resultBanner.hidden = !terminal;
    setButtonBusy(els.btnOpenOutput, openBusy);
    if (els.btnOpenOutputLabel) {
      els.btnOpenOutputLabel.textContent = openBusy ? '正在打开…' : '打开输出目录';
    }
    if (!terminal) {
      els.btnOpenOutput.disabled = true;
      els.resultMessage.removeAttribute('role');
      return;
    }

    let tone = 'success';
    let title = '';
    let message = '';
    let canOpen = false;

    if (status === 'succeeded') {
      tone = 'success';
      title = '转写完成';
      const files = Array.isArray(task.createdFiles) ? task.createdFiles : [];
      if (files.length > 0) {
        message = 'WhisperX 已正常退出，结果文件已写入输出目录。';
      } else {
        message = 'WhisperX 已正常退出，但未在输出目录检测到预期结果文件，请检查输出目录与日志。';
      }
      renderResultFiles(files);
      els.resultFiles.hidden = files.length === 0;
      canOpen = true;
    } else if (status === 'failed') {
      tone = 'danger';
      title = '转写失败';
      message = task.error || 'WhisperX 执行失败，请查看运行日志后重试。';
      els.resultFiles.hidden = true;
      els.resultFiles.replaceChildren();
      canOpen = false;
    } else {
      tone = 'warn';
      title = '任务已停止';
      message = '已终止 Python 与 ffmpeg 子进程。输出文件可能不完整，请检查输出目录。';
      els.resultFiles.hidden = true;
      els.resultFiles.replaceChildren();
      canOpen = true;
    }

    const outputPath = task.output && typeof task.output.path === 'string' ? task.output.path : '';
    const showOutputPath = Boolean(outputPath && canOpen);
    const showOpen = Boolean(canOpen && outputPath);

    els.resultBanner.dataset.tone = tone;
    els.resultTitle.textContent = title;
    if (tone === 'danger') {
      els.resultMessage.setAttribute('role', 'alert');
    } else {
      els.resultMessage.removeAttribute('role');
    }
    els.resultMessage.textContent = message;
    els.resultOutput.hidden = !showOutputPath;
    els.resultOutputPath.textContent = showOutputPath ? outputPath : '';
    els.btnOpenOutput.hidden = !showOpen;
    els.btnOpenOutput.disabled = Boolean(active || openBusy);
  }

  function fileBasename(filePath) {
    const text = typeof filePath === 'string' ? filePath : '';
    const parts = text.split(/[\\/]/);
    return parts[parts.length - 1] || '';
  }

  function isParsedOutputNearBottom() {
    const view = els.parsedOutputView;
    return view.scrollHeight - view.scrollTop - view.clientHeight < 48;
  }

  function renderParsedOutput(snapshot, task) {
    const format = els.optFormat.value;
    const visible = format === 'txt' || format === 'all';
    els.parsedOutputSection.hidden = !visible;
    if (!visible) {
      runtime.parsedOutputKey = null;
      return;
    }

    const status = task.status || 'idle';
    const active = ACTIVE_STATUSES.has(status);
    const outputText =
      task.outputText && typeof task.outputText === 'object' ? task.outputText : null;
    const outputFormat =
      task.output && typeof task.output.format === 'string' ? task.output.format : null;

    let meta = '';
    let empty = '';
    let text = '';
    let tone = '';
    let isLive = false;

    if (status === 'idle') {
      empty = '转写完成后，解析文本会自动显示在这里。';
    } else if (active) {
      if (
        outputText &&
        outputText.available &&
        typeof outputText.text === 'string' &&
        outputText.text !== ''
      ) {
        text = outputText.text;
        const count = Number.isFinite(outputText.lineCount) ? outputText.lineCount : 0;
        meta = `解析中… · ${count} 段`;
        isLive = true;
      } else {
        empty = '正在解析，文本会随转写进度显示…';
      }
    } else if (status === 'succeeded') {
      if (outputFormat !== 'txt' && outputFormat !== 'all') {
        const label = outputFormat ? String(outputFormat).toUpperCase() : '未知';
        empty = `上一次转写的输出格式为 ${label}，未生成 TXT 文本。`;
      } else if (!outputText) {
        empty = '本次任务未生成解析文本。';
      } else if (outputText.error) {
        empty = String(outputText.error);
        tone = 'error';
        const fullPath = typeof outputText.path === 'string' ? outputText.path : '';
        if (fullPath && !empty.includes(fullPath)) empty += `\n完整路径：${fullPath}`;
        meta = fileBasename(outputText.path);
      } else {
        const name = fileBasename(outputText.path);
        const parts = [];
        if (name) parts.push(name);
        const lineCount = Number.isFinite(outputText.lineCount)
          ? outputText.lineCount
          : typeof outputText.text === 'string' && outputText.text
            ? outputText.text.split('\n').length
            : 0;
        parts.push(`${lineCount} 行`);
        if (outputText.truncated) parts.push('已截断，仅显示前 2 MB');
        meta = parts.join(' · ');
        if (typeof outputText.text === 'string' && outputText.text !== '') {
          text = outputText.text;
        } else {
          empty = '（TXT 文件为空）';
        }
      }
    } else if (status === 'failed' || status === 'stopped') {
      if (
        outputText &&
        outputText.available &&
        typeof outputText.text === 'string' &&
        outputText.text !== ''
      ) {
        text = outputText.text;
        empty = '任务未完成，以下为已解析的部分文本，可能与最终结果不一致。';
        tone = 'warning';
        const count = Number.isFinite(outputText.lineCount) ? outputText.lineCount : 0;
        meta = `未完成 · ${count} 段`;
      } else {
        empty = '本次任务未生成解析文本。';
        tone = 'warning';
        meta = '未完成';
      }
    } else {
      empty = '转写完成后，解析文本会自动显示在这里。';
    }

    const key = JSON.stringify([visible, status, outputFormat, meta, empty, tone, text]);
    if (runtime.parsedOutputKey === key) return;
    const nearBottom = isParsedOutputNearBottom();
    runtime.parsedOutputKey = key;

    els.parsedOutputMeta.textContent = meta;
    if (tone === 'error') {
      els.parsedOutputEmpty.setAttribute('role', 'alert');
    } else {
      els.parsedOutputEmpty.removeAttribute('role');
    }
    els.parsedOutputEmpty.textContent = empty;
    els.parsedOutputEmpty.hidden = !empty;
    els.parsedOutputEmpty.dataset.tone = tone;
    els.parsedOutputText.textContent = text;
    els.parsedOutputText.hidden = !text;
    const viewState = text ? 'text' : active ? 'loading' : 'empty';
    els.parsedOutputView.dataset.state = viewState;
    els.parsedOutputView.setAttribute('aria-busy', viewState === 'loading' ? 'true' : 'false');

    if (isLive) {
      if (nearBottom) els.parsedOutputView.scrollTop = els.parsedOutputView.scrollHeight;
    } else if (status === 'succeeded' && text) {
      els.parsedOutputView.scrollTop = 0;
    }
  }

  function renderRun(snapshot, task, active) {
    const status = task.status || 'idle';
    let statusInfo = deriveStatus(task, snapshot);

    const startingVisual = runtime.local.starting && !active;
    if (startingVisual) {
      statusInfo = { label: '正在启动…', tone: 'accent' };
    }

    els.statusPill.dataset.tone = statusInfo.tone;
    els.statusPill.setAttribute('aria-busy', String(Boolean(active || startingVisual)));
    els.statusLabel.textContent = statusInfo.label;

    const showProgress = active || startingVisual;
    els.progress.hidden = !showProgress;
    els.progress.dataset.tone = status === 'stopping' ? 'warn' : 'accent';

    const percent = getTaskProgressPercent(task);
    if (percent !== null) {
      const rounded = Math.round(percent);
      els.progress.dataset.mode = 'determinate';
      els.progress.setAttribute('aria-valuenow', String(rounded));
      els.progress.setAttribute('aria-valuemin', '0');
      els.progress.setAttribute('aria-valuemax', '100');
      els.progress.setAttribute('aria-valuetext', `${rounded}%`);
      els.progress.style.setProperty('--progress-percent', `${percent}%`);
    } else {
      els.progress.dataset.mode = 'indeterminate';
      els.progress.removeAttribute('aria-valuenow');
      els.progress.removeAttribute('aria-valuetext');
      els.progress.style.removeProperty('--progress-percent');
    }

    renderResultBanner(task, active);
    renderParsedOutput(snapshot, task);
    updateElapsed();
  }

  function updateStartControls(snapshot, active, env, speaker) {
    const status = snapshot.task ? snapshot.task.status : 'idle';
    const audio = snapshot.audio;
    const output = snapshot.output;
    const envStatus = env.status || 'unchecked';

    let hint = '';
    if (active) {
      hint =
        status === 'stopping'
          ? '正在终止子进程，请稍候…'
          : '任务正在运行，下方会实时显示日志。';
    } else if (runtime.local.starting) {
      hint = '正在启动转写任务…';
    } else if (!audio) {
      hint = '请先选择音频文件。';
    } else if (!output) {
      hint = snapshot.outputError || '请选择可写的输出目录。';
    } else if (envStatus === 'checking') {
      hint = '正在检查本地环境，请稍候…';
    } else if (envStatus !== 'ok') {
      hint = '请先解决本地环境问题后再开始转写。';
    } else if (!speaker.valid) {
      hint = speaker.error;
    } else {
      hint = '配置已就绪，点击开始转写。';
    }
    els.startHint.textContent = hint;

    const canStart = Boolean(
      !active &&
        !runtime.local.starting &&
        audio &&
        output &&
        envStatus === 'ok' &&
        speaker.valid
    );

    const starting = Boolean(runtime.local.starting);
    const stopBusy = Boolean(status === 'stopping' || runtime.local.stopping);

    els.btnStart.hidden = Boolean(active);
    els.btnStart.disabled = !canStart;
    setButtonBusy(els.btnStart, starting);
    els.btnStartLabel.textContent = starting ? '正在启动…' : '开始转写';

    els.btnStop.hidden = !active;
    const canStop = status === 'starting' || status === 'running';
    els.btnStop.disabled = Boolean(!canStop || runtime.local.stopping);
    setButtonBusy(els.btnStop, stopBusy);
    els.btnStopLabel.textContent = stopBusy ? '正在停止…' : '停止任务';
  }

  // ---------------------------------------------------------------------------
  // Render: settings dialog

  function setEnvCheckRow(row, detailEl, state, detailText) {
    row.dataset.state = state;
    const mark = row.querySelector('.check-mark');
    if (mark) {
      mark.textContent = state === 'ok' ? '✓' : state === 'fail' ? '✕' : '…';
    }
    detailEl.textContent = detailText;
  }

  function renderSettingsEnvironment(env) {
    const status = env.status || 'unchecked';
    els.settingsEnvPill.dataset.status = status;
    const envBusy = Boolean(runtime.local.envBusy || status === 'checking');
    setButtonBusy(els.btnCheckEnv, envBusy);
    els.btnCheckEnv.textContent = envBusy
      ? '检查中…'
      : status === 'unchecked'
        ? '检查环境'
        : '重新检查';

    if (status === 'checking') {
      els.settingsEnvPill.textContent = '正在检查…';
      setEnvCheckRow(els.envCheckPython, els.envCheckPythonDetail, 'pending', '检查中…');
      setEnvCheckRow(els.envCheckWhisperx, els.envCheckWhisperxDetail, 'pending', '检查中…');
      setEnvCheckRow(els.envCheckFfmpeg, els.envCheckFfmpegDetail, 'pending', '检查中…');
      return;
    }

    if (status !== 'ok' && status !== 'error') {
      els.settingsEnvPill.textContent = '尚未检查';
      setEnvCheckRow(els.envCheckPython, els.envCheckPythonDetail, 'pending', '尚未检查');
      setEnvCheckRow(els.envCheckWhisperx, els.envCheckWhisperxDetail, 'pending', '尚未检查');
      setEnvCheckRow(els.envCheckFfmpeg, els.envCheckFfmpegDetail, 'pending', '尚未检查');
      return;
    }

    els.settingsEnvPill.textContent = status === 'ok' ? '环境就绪' : '环境未就绪';

    const python = env.python || {};
    const whisperx = env.whisperx || {};
    const ffmpeg = env.ffmpeg || {};

    setEnvCheckRow(
      els.envCheckPython,
      els.envCheckPythonDetail,
      python.ok ? 'ok' : 'fail',
      python.ok
        ? python.version
          ? `Python ${python.version}`
          : 'Python 可运行'
        : python.error || 'Python 不可用'
    );
    setEnvCheckRow(
      els.envCheckWhisperx,
      els.envCheckWhisperxDetail,
      whisperx.ok ? 'ok' : 'fail',
      whisperx.ok
        ? whisperx.version
          ? `WhisperX ${whisperx.version}`
          : 'WhisperX CLI 可导入'
        : whisperx.error || 'WhisperX 不可用'
    );
    setEnvCheckRow(
      els.envCheckFfmpeg,
      els.envCheckFfmpegDetail,
      ffmpeg.ok ? 'ok' : 'fail',
      ffmpeg.ok
        ? ffmpeg.version
          ? `ffmpeg ${ffmpeg.version}`
          : 'ffmpeg 可执行'
        : ffmpeg.error || 'ffmpeg 不可用'
    );
  }

  function renderSettingsTabs() {
    const current = SETTINGS_TABS.has(runtime.settingsTab) ? runtime.settingsTab : 'general';
    runtime.settingsTab = current;
    for (const tab of els.settingsTabs) {
      const activeTab = tab.dataset.settingsTab === current;
      tab.setAttribute('aria-selected', String(activeTab));
      tab.tabIndex = activeTab ? 0 : -1;
      tab.classList.toggle('is-active', activeTab);
    }
    for (const panel of els.settingsPanels) {
      panel.hidden = panel.dataset.settingsPanel !== current;
    }
  }

  function diagnosticMark(status) {
    if (status === 'ok') return '✓';
    if (status === 'warn') return '⚠';
    if (status === 'fail') return '✗';
    return '–';
  }

  function diagnosticLabel(status) {
    if (status === 'ok') return '通过';
    if (status === 'warn') return '警告';
    if (status === 'fail') return '失败';
    return '跳过';
  }

  function renderDiagnostics() {
    const busy = Boolean(runtime.local.diagnosticsBusy);
    setButtonBusy(els.btnRunDiagnostics, busy);
    els.btnRunDiagnostics.textContent = busy ? '正在诊断…' : '一键诊断';
    els.diagnosticsError.textContent = runtime.diagnosticsError;
    els.diagnosticsError.hidden = !runtime.diagnosticsError;

    const report = runtime.diagnostics;
    if (!report || !Array.isArray(report.items)) {
      els.diagnosticsResults.hidden = true;
      els.diagnosticsList.replaceChildren();
      els.diagnosticsSummary.textContent = '';
      return;
    }

    const counts = { ok: 0, warn: 0, fail: 0, skip: 0 };
    for (const item of report.items) {
      const status = item && counts[item.status] !== undefined ? item.status : 'skip';
      counts[status] += 1;
    }
    const summaryParts = [
      `通过 ${counts.ok}`,
      `警告 ${counts.warn}`,
      `失败 ${counts.fail}`,
      `跳过 ${counts.skip}`,
    ];
    els.diagnosticsSummary.textContent = `诊断完成：${summaryParts.join(' · ')}`;
    els.diagnosticsSummary.dataset.tone = counts.fail > 0 ? 'danger' : counts.warn > 0 ? 'warn' : 'success';

    const fragment = document.createDocumentFragment();
    for (const item of report.items) {
      if (!item || typeof item !== 'object') continue;
      const status = ['ok', 'warn', 'fail', 'skip'].includes(item.status) ? item.status : 'skip';
      const li = document.createElement('li');
      li.className = 'diagnostic-item';
      li.dataset.status = status;

      const mark = document.createElement('span');
      mark.className = 'diagnostic-mark';
      mark.setAttribute('aria-hidden', 'true');
      mark.textContent = diagnosticMark(status);

      const copy = document.createElement('div');
      copy.className = 'diagnostic-copy';
      const titleRow = document.createElement('div');
      titleRow.className = 'diagnostic-title-row';
      const title = document.createElement('strong');
      title.textContent = item.label || item.id || '检查项';
      const statusLabel = document.createElement('span');
      statusLabel.className = 'diagnostic-status';
      statusLabel.textContent = diagnosticLabel(status);
      titleRow.append(title, statusLabel);
      const detail = document.createElement('p');
      detail.className = 'diagnostic-detail';
      detail.textContent = item.detail || '';
      copy.append(titleRow, detail);

      if (item.hint) {
        const hint = document.createElement('p');
        hint.className = 'diagnostic-hint';
        hint.textContent = `修复提示：${item.hint}`;
        copy.append(hint);
      }

      li.append(mark, copy);
      fragment.append(li);
    }
    els.diagnosticsList.replaceChildren(fragment);
    els.diagnosticsResults.hidden = false;
  }

  function renderAbout(snapshot) {
    const app = snapshot.app || {};
    const env = snapshot.environment || {};
    els.aboutAppName.textContent = app.name || 'WhisperX Desktop';
    els.aboutAppVersion.textContent = app.version || '—';
    els.aboutElectronVersion.textContent = app.electron || '—';
    els.aboutNodeVersion.textContent = app.node || '—';
    els.aboutChromeVersion.textContent = app.chrome || '—';

    const envStatus = env.status || 'unchecked';
    if (env.python && env.python.ok) {
      els.aboutPythonVersion.textContent = env.python.version || '可运行';
    } else if (envStatus === 'checking') {
      els.aboutPythonVersion.textContent = '检查中…';
    } else if (envStatus === 'error') {
      els.aboutPythonVersion.textContent = '不可用';
    } else {
      els.aboutPythonVersion.textContent = '尚未检查';
    }

    if (env.whisperx && env.whisperx.ok) {
      els.aboutWhisperxVersion.textContent = env.whisperx.version || '可导入';
    } else if (envStatus === 'checking') {
      els.aboutWhisperxVersion.textContent = '检查中…';
    } else if (envStatus === 'error') {
      els.aboutWhisperxVersion.textContent = '不可用';
    } else {
      els.aboutWhisperxVersion.textContent = '尚未检查';
    }
  }

  function renderSettings(snapshot, active) {
    const settings = snapshot.settings || {};
    const env = snapshot.environment || { status: 'unchecked' };
    const envStatus = env.status || 'unchecked';

    renderSettingsTabs();

    const monitorEnabled = settings.monitorEnabled !== false;
    els.optMonitorEnabled.checked = monitorEnabled;
    els.optMonitorEnabled.disabled = Boolean(runtime.local.monitorBusy);
    const monitorRow = els.optMonitorEnabled.closest('.switch-row');
    if (monitorRow) monitorRow.classList.toggle('is-disabled', runtime.local.monitorBusy);

    const logBusy = Boolean(runtime.local.logBusy);
    const logChoosing = runtime.local.logAction === 'choose';
    const logResetting = runtime.local.logAction === 'reset';
    const logDir = typeof settings.logDir === 'string' ? settings.logDir : '';
    els.settingsLogDir.textContent = logDir || '未设置';
    els.settingsLogDir.title = logDir;
    const logDirContainer = els.settingsLogDir.closest('.output-path');
    if (logDirContainer) logDirContainer.title = logDir;
    els.settingsLogDirBadge.hidden = false;
    els.settingsLogDirBadge.textContent = settings.logDirIsDefault === false ? '自定义' : '默认';
    els.btnChooseLogDir.disabled = logBusy;
    els.btnChooseLogDir.textContent = logChoosing ? '正在选择…' : '更改…';
    setButtonBusy(els.btnChooseLogDir, logChoosing);
    const logDirIsDefault = settings.logDirIsDefault !== false;
    els.btnResetLogDir.hidden = logDirIsDefault;
    els.btnResetLogDir.disabled = Boolean(logBusy || logDirIsDefault);
    els.btnResetLogDir.textContent = logResetting ? '正在恢复…' : '恢复默认';
    setButtonBusy(els.btnResetLogDir, logResetting);
    const logFile = typeof settings.logFileToday === 'string' ? settings.logFileToday : '';
    els.settingsLogFile.textContent = logFile;
    els.settingsLogFile.title = logFile;
    const logLevels =
      snapshot.catalog && Array.isArray(snapshot.catalog.logLevels)
        ? snapshot.catalog.logLevels
        : [];
    const logLevel = logLevels.some((item) => item && item.value === settings.logLevel)
      ? settings.logLevel
      : 'info';
    els.optLogLevel.value = logLevel;
    els.optLogLevel.disabled = logBusy;
    els.logSettingsError.textContent = runtime.logSettingsError;
    els.logSettingsError.hidden = !runtime.logSettingsError;
    const loggingError = typeof settings.loggingError === 'string' ? settings.loggingError : '';
    els.logWriteError.textContent = loggingError ? `日志文件写入失败：${loggingError}` : '';
    els.logWriteError.hidden = !loggingError;

    const pathText = settings.pythonPath
      ? settings.pythonPath
      : '未自动找到 Python，请手动选择解释器';
    els.settingsPythonPath.textContent = pathText;
    els.settingsPythonPath.title = settings.pythonPath || pathText;

    els.settingsPythonSource.hidden = !settings.pythonPath;
    els.settingsPythonSource.textContent = settings.isCustom ? '自定义' : '自动检测';

    renderSettingsEnvironment(env);

    const envLocked = Boolean(active || runtime.local.starting);
    const busy = Boolean(
      runtime.local.settingsBusy ||
        runtime.local.envBusy ||
        envStatus === 'checking' ||
        envLocked
    );
    const settingsChoosing = runtime.local.settingsAction === 'choose';
    const settingsResetting = runtime.local.settingsAction === 'reset';
    els.btnCheckEnv.disabled = busy;
    els.btnChoosePython.disabled = busy;
    els.btnChoosePython.textContent = settingsChoosing ? '正在选择…' : '选择 Python…';
    setButtonBusy(els.btnChoosePython, settingsChoosing);
    els.btnResetPython.disabled = Boolean(busy || !settings.isCustom);
    els.btnResetPython.textContent = settingsResetting ? '正在恢复…' : '恢复自动检测';
    setButtonBusy(els.btnResetPython, settingsResetting);
    els.btnRunDiagnostics.disabled = Boolean(busy || runtime.local.diagnosticsBusy);

    renderDiagnostics();
    renderAbout(snapshot);

    els.settingsError.textContent = runtime.settingsError;
    els.settingsError.hidden = !runtime.settingsError;
  }

  // ---------------------------------------------------------------------------
  // Main render

  function render() {
    const snapshot = runtime.snapshot;
    if (!snapshot) return;

    const task = snapshot.task || { status: 'idle' };
    const env = snapshot.environment || { status: 'unchecked' };
    const active = isActiveStatus(task.status || 'idle');
    const locked = Boolean(active || runtime.local.starting);

    renderEnvironment(env, locked, active);
    renderAudio(snapshot, locked);
    renderOutput(snapshot, locked);
    renderSelects(locked);

    const speakerResult = validateSpeakerInputs();

    els.btnOpenSettings.disabled = false;

    renderRun(snapshot, task, active);
    updateStartControls(snapshot, active, env, speakerResult);
    renderMonitor();
    renderSettings(snapshot, active);
  }

  function updateElapsed() {
    const snapshot = runtime.snapshot;
    if (!snapshot) return;
    const task = snapshot.task || {};
    const startedAt = typeof task.startedAt === 'number' ? task.startedAt : null;
    const finishedAt = typeof task.finishedAt === 'number' ? task.finishedAt : null;

    if (startedAt !== null && isActiveStatus(task.status)) {
      const now = Date.now();
      const elapsedText = `已运行 ${formatClock(now - startedAt)}`;
      const remaining = estimateRemainingMs(task, now);
      const etaText =
        remaining === null ? '预计剩余 —' : `预计剩余 ~${formatClock(remaining)}`;
      els.taskElapsed.hidden = false;
      els.taskElapsed.textContent = `${elapsedText} · ${etaText}`;
    } else if (startedAt !== null && finishedAt !== null) {
      els.taskElapsed.hidden = false;
      els.taskElapsed.textContent = `耗时 ${formatDurationHuman(finishedAt - startedAt)}`;
    } else {
      els.taskElapsed.hidden = true;
      els.taskElapsed.textContent = '';
    }
  }

  // ---------------------------------------------------------------------------
  // Dialog helpers

  function selectSettingsTab(tab) {
    if (!SETTINGS_TABS.has(tab)) return;
    runtime.settingsTab = tab;
    renderSettingsTabs();
  }

  function openSettings(tab = 'general') {
    if (!runtime.snapshot) return;
    const target = typeof tab === 'string' && SETTINGS_TABS.has(tab) ? tab : 'general';
    runtime.settingsTab = target;
    setSettingsError('');
    setLogSettingsError('');
    if (!els.settingsDialog.open) {
      const active = document.activeElement;
      runtime.settingsReturnFocus =
        active && typeof active.focus === 'function' && !els.settingsDialog.contains(active)
          ? active
          : null;
      els.settingsDialog.showModal();
    }
    render();
  }

  function restoreSettingsFocus() {
    const target = runtime.settingsReturnFocus;
    runtime.settingsReturnFocus = null;
    if (target && typeof target.focus === 'function' && document.contains(target)) {
      target.focus();
      if (document.activeElement === target) return;
    }
    if (els.btnOpenSettings && !els.btnOpenSettings.disabled) {
      els.btnOpenSettings.focus();
    }
  }

  function closeSettings() {
    if (els.settingsDialog.open) els.settingsDialog.close();
    setSettingsError('');
    setLogSettingsError('');
  }

  function openConflictDialog(conflicts, payload) {
    runtime.pendingConflictPayload = payload;
    runtime.conflictBusy = false;
    els.conflictList.replaceChildren();
    for (const name of conflicts) {
      const item = document.createElement('li');
      item.textContent = String(name);
      els.conflictList.append(item);
    }
    els.btnConflictConfirm.disabled = false;
    els.btnConflictCancel.disabled = false;
    els.btnConflictConfirm.textContent = '覆盖并继续';
    if (!els.conflictDialog.open) els.conflictDialog.showModal();
  }

  function cancelConflictDialog() {
    if (runtime.conflictBusy) return;
    runtime.pendingConflictPayload = null;
    if (els.conflictDialog.open) els.conflictDialog.close();
  }

  // ---------------------------------------------------------------------------
  // Actions

  async function pickAudio() {
    if (
      !runtime.snapshot ||
      isTaskActive(runtime.snapshot) ||
      runtime.local.starting ||
      runtime.local.audioBusy
    ) {
      return;
    }
    runtime.local.audioBusy = true;
    render();
    let result;
    try {
      result = await api.selectAudio();
    } catch (error) {
      showToast(`无法选择音频文件：${error && error.message ? error.message : '未知错误'}`, 'error');
      return;
    } finally {
      runtime.local.audioBusy = false;
      render();
    }
    applyResultState(result);
    if (result && result.ok === false) {
      showToast(result.error || '无法选择音频文件。', 'error');
    }
  }

  async function pickOutputDir() {
    if (
      !runtime.snapshot ||
      isTaskActive(runtime.snapshot) ||
      runtime.local.starting ||
      runtime.local.outputBusy
    ) {
      return;
    }
    runtime.local.outputBusy = true;
    runtime.local.outputAction = 'select';
    render();
    let result;
    try {
      result = await api.selectOutputDir();
    } catch (error) {
      showToast(`无法选择输出目录：${error && error.message ? error.message : '未知错误'}`, 'error');
      return;
    } finally {
      runtime.local.outputBusy = false;
      runtime.local.outputAction = null;
      render();
    }
    applyResultState(result);
    if (result && result.ok === false) {
      showToast(result.error || '无法选择输出目录。', 'error');
    }
  }

  async function resetOutputDir() {
    if (
      !runtime.snapshot ||
      isTaskActive(runtime.snapshot) ||
      runtime.local.starting ||
      runtime.local.outputBusy
    ) {
      return;
    }
    runtime.local.outputBusy = true;
    runtime.local.outputAction = 'reset';
    render();
    let result;
    try {
      result = await api.resetOutputDir();
    } catch (error) {
      showToast(`无法恢复默认输出目录：${error && error.message ? error.message : '未知错误'}`, 'error');
      return;
    } finally {
      runtime.local.outputBusy = false;
      runtime.local.outputAction = null;
      render();
    }
    applyResultState(result);
    if (result && result.ok === false) {
      showToast(result.error || '无法恢复默认输出目录。', 'error');
    }
  }

  async function checkEnvironment() {
    if (runtime.local.envBusy) return;
    runtime.local.envBusy = true;
    render();
    try {
      const result = await api.checkEnvironment();
      applyResultState(result);
      if (result && result.ok === false) {
        if (els.settingsDialog.open) {
          setSettingsError(result.error || '无法检查本地环境。');
        } else {
          showToast(result.error || '无法检查本地环境。', 'error');
        }
      }
    } catch (error) {
      const message = `检查本地环境失败：${error && error.message ? error.message : '未知错误'}`;
      if (els.settingsDialog.open) setSettingsError(message);
      else showToast(message, 'error');
    } finally {
      runtime.local.envBusy = false;
      render();
    }
  }

  async function updateMonitorEnabled(enabled) {
    if (runtime.local.monitorBusy || !runtime.snapshot) return;
    const next = Boolean(enabled);
    runtime.local.monitorBusy = true;
    els.optMonitorEnabled.disabled = true;
    els.btnMonitorToggle.disabled = true;
    let result;
    try {
      result = await api.setMonitorEnabled(next);
    } catch (error) {
      result = {
        ok: false,
        error: `无法更新监控设置：${error && error.message ? error.message : '未知错误'}`,
      };
    } finally {
      runtime.local.monitorBusy = false;
    }
    applyResultState(result);
    if (result && result.ok === false) {
      showToast(result.error || '无法更新监控设置。', 'error');
    }
    const enabledNow =
      runtime.snapshot && runtime.snapshot.settings
        ? runtime.snapshot.settings.monitorEnabled !== false
        : next;
    if (!enabledNow) runtime.monitor = null;
    render();
  }

  async function handleRunDiagnostics() {
    if (runtime.local.diagnosticsBusy) return;
    const snapshot = runtime.snapshot;
    if (!snapshot || isTaskActive(snapshot) || runtime.local.starting) return;
    runtime.local.diagnosticsBusy = true;
    runtime.diagnostics = null;
    runtime.diagnosticsError = '';
    render();
    let result;
    try {
      result = await api.runDiagnostics();
    } catch (error) {
      result = {
        ok: false,
        error: `运行诊断失败：${error && error.message ? error.message : '未知错误'}`,
      };
    } finally {
      runtime.local.diagnosticsBusy = false;
    }
    applyResultState(result);
    if (result && result.ok === false) {
      runtime.diagnosticsError = result.error || '诊断失败，请重试。';
    } else if (result && result.diagnostics) {
      runtime.diagnostics = result.diagnostics;
      runtime.diagnosticsError = '';
    }
    render();
  }

  async function handleStart() {
    const snapshot = runtime.snapshot;
    if (!snapshot || runtime.local.starting || isTaskActive(snapshot)) return;
    if (!snapshot.audio || !snapshot.output) return;

    const speakerResult = validateSpeakerInputs();
    if (!speakerResult.valid) {
      render();
      return;
    }

    const payload = {
      audioId: snapshot.audio.id,
      outputId: snapshot.output.id,
      options: readOptions(speakerResult),
    };

    runtime.local.starting = true;
    render();

    let result;
    try {
      result = await api.startTask(payload);
    } catch (error) {
      result = {
        ok: false,
        code: 'IPC_FAILED',
        error: `启动转写任务失败：${error && error.message ? error.message : '未知错误'}`,
      };
    } finally {
      runtime.local.starting = false;
    }

    applyResultState(result);
    render();

    if (!result) {
      showToast('启动转写任务失败，请重试。', 'error');
      return;
    }
    if (result.ok) return;
    if (result.code === 'OUTPUT_CONFLICT') {
      openConflictDialog(Array.isArray(result.conflicts) ? result.conflicts : [], payload);
      return;
    }
    showToast(result.error || '无法启动转写任务。', 'error');
  }

  async function handleStop() {
    const snapshot = runtime.snapshot;
    if (!snapshot || runtime.local.stopping) return;
    const status = snapshot.task ? snapshot.task.status : 'idle';
    if (status !== 'starting' && status !== 'running' && status !== 'stopping') return;

    runtime.local.stopping = true;
    render();
    try {
      const result = await api.stopTask();
      if (result && result.code === 'NO_ACTIVE_TASK') {
        try {
          const fresh = await api.getState();
          applyResultState(fresh);
        } catch {
          applyResultState(result);
        }
      } else {
        applyResultState(result);
        if (result && result.ok === false) {
          showToast(result.error || '停止任务失败。', 'error');
        }
      }
    } catch (error) {
      showToast(`停止任务失败：${error && error.message ? error.message : '未知错误'}`, 'error');
    } finally {
      runtime.local.stopping = false;
      render();
    }
  }

  async function handleOpenOutput() {
    if (runtime.local.openBusy) return;
    runtime.local.openBusy = true;
    render();
    try {
      const result = await api.openOutputDir();
      applyResultState(result);
      if (result && result.ok === false) {
        showToast(result.error || '无法打开输出目录。', 'error');
      }
    } catch (error) {
      showToast(`无法打开输出目录：${error && error.message ? error.message : '未知错误'}`, 'error');
    } finally {
      runtime.local.openBusy = false;
      render();
    }
  }

  async function handleChoosePython() {
    if (runtime.local.settingsBusy) return;
    setSettingsError('');
    runtime.local.settingsBusy = true;
    runtime.local.settingsAction = 'choose';
    render();
    try {
      const result = await api.choosePython();
      applyResultState(result);
      if (result && result.ok === false) {
        setSettingsError(result.error || '无法选择 Python 解释器。');
      }
    } catch (error) {
      setSettingsError(`选择 Python 失败：${error && error.message ? error.message : '未知错误'}`);
    } finally {
      runtime.local.settingsBusy = false;
      runtime.local.settingsAction = null;
      render();
    }
  }

  async function handleChooseLogDir() {
    if (runtime.local.logBusy || !runtime.snapshot) return;
    setLogSettingsError('');
    runtime.local.logBusy = true;
    runtime.local.logAction = 'choose';
    render();
    let result;
    try {
      result = await api.chooseLogDir();
    } catch (error) {
      result = {
        ok: false,
        error: `无法选择日志目录：${error && error.message ? error.message : '未知错误'}`,
      };
    } finally {
      runtime.local.logBusy = false;
      runtime.local.logAction = null;
    }
    applyResultState(result);
    if (result && result.ok === false) {
      const message = result.error || '无法选择日志目录。';
      setLogSettingsError(message);
      showToast(message, 'error');
    }
    render();
  }

  async function handleResetLogDir() {
    if (runtime.local.logBusy || !runtime.snapshot) return;
    setLogSettingsError('');
    runtime.local.logBusy = true;
    runtime.local.logAction = 'reset';
    render();
    let result;
    try {
      result = await api.resetLogDir();
    } catch (error) {
      result = {
        ok: false,
        error: `无法恢复默认日志目录：${error && error.message ? error.message : '未知错误'}`,
      };
    } finally {
      runtime.local.logBusy = false;
      runtime.local.logAction = null;
    }
    applyResultState(result);
    if (result && result.ok === false) {
      const message = result.error || '无法恢复默认日志目录。';
      setLogSettingsError(message);
      showToast(message, 'error');
    }
    render();
  }

  async function updateLogLevel(level) {
    if (runtime.local.logBusy || !runtime.snapshot) return;
    setLogSettingsError('');
    runtime.local.logBusy = true;
    runtime.local.logAction = 'level';
    els.optLogLevel.disabled = true;
    let result;
    try {
      result = await api.setLogLevel(level);
    } catch (error) {
      result = {
        ok: false,
        error: `无法更新日志级别：${error && error.message ? error.message : '未知错误'}`,
      };
    } finally {
      runtime.local.logBusy = false;
      runtime.local.logAction = null;
    }
    applyResultState(result);
    if (result && result.ok === false) {
      const message = result.error || '无法更新日志级别。';
      setLogSettingsError(message);
      showToast(message, 'error');
    }
    render();
  }

  async function handleResetPython() {
    if (runtime.local.settingsBusy) return;
    setSettingsError('');
    runtime.local.settingsBusy = true;
    runtime.local.settingsAction = 'reset';
    render();
    try {
      const result = await api.resetPython();
      applyResultState(result);
      if (result && result.ok === false) {
        setSettingsError(result.error || '无法恢复自动检测。');
      }
    } catch (error) {
      setSettingsError(`恢复自动检测失败：${error && error.message ? error.message : '未知错误'}`);
    } finally {
      runtime.local.settingsBusy = false;
      runtime.local.settingsAction = null;
      render();
    }
  }

  async function confirmConflict() {
    if (runtime.conflictBusy || !runtime.pendingConflictPayload) return;
    const payload = { ...runtime.pendingConflictPayload, overwrite: true };

    runtime.conflictBusy = true;
    els.btnConflictConfirm.disabled = true;
    els.btnConflictCancel.disabled = true;
    els.btnConflictConfirm.textContent = '正在启动…';

    let result;
    try {
      result = await api.startTask(payload);
    } catch (error) {
      result = {
        ok: false,
        code: 'IPC_FAILED',
        error: `启动转写任务失败：${error && error.message ? error.message : '未知错误'}`,
      };
    } finally {
      runtime.conflictBusy = false;
      runtime.pendingConflictPayload = null;
      els.btnConflictConfirm.disabled = false;
      els.btnConflictCancel.disabled = false;
      els.btnConflictConfirm.textContent = '覆盖并继续';
      if (els.conflictDialog.open) els.conflictDialog.close();
    }

    applyResultState(result);
    render();
    if (!result) {
      showToast('启动转写任务失败，请重试。', 'error');
      return;
    }
    if (result.ok === false) {
      showToast(result.error || '无法启动转写任务。', 'error');
    }
  }

  // ---------------------------------------------------------------------------
  // Events

  function bindEvents() {
    els.btnSelectAudio.addEventListener('click', pickAudio);
    els.btnChangeAudio.addEventListener('click', pickAudio);
    els.btnSelectOutput.addEventListener('click', pickOutputDir);
    els.btnResetOutput.addEventListener('click', resetOutputDir);
    els.btnStart.addEventListener('click', handleStart);
    els.btnStop.addEventListener('click', handleStop);
    els.btnOpenOutput.addEventListener('click', handleOpenOutput);
    els.btnOpenSettings.addEventListener('click', () => openSettings('general'));
    els.btnEnvRetry.addEventListener('click', checkEnvironment);
    els.btnEnvSettings.addEventListener('click', () => openSettings('environment'));
    els.btnMonitorToggle.addEventListener('click', () => {
      const enabled = runtime.snapshot && runtime.snapshot.settings
        ? runtime.snapshot.settings.monitorEnabled !== false
        : true;
      updateMonitorEnabled(!enabled);
    });
    els.btnMonitorCollapse.addEventListener('click', () => {
      runtime.monitorCollapsed = !runtime.monitorCollapsed;
      renderMonitor();
    });

    els.optLanguage.addEventListener('change', () => render());
    els.optModel.addEventListener('change', () => render());
    els.optDevice.addEventListener('change', () => render());
    els.optFormat.addEventListener('change', () => render());
    els.optFastAlign.addEventListener('change', () => render());
    els.optDiarize.addEventListener('change', () => render());
    els.optMinSpeakers.addEventListener('input', () => render());
    els.optMaxSpeakers.addEventListener('input', () => render());

    els.btnSettingsCloseX.addEventListener('click', closeSettings);
    els.btnSettingsDone.addEventListener('click', closeSettings);
    els.btnChoosePython.addEventListener('click', handleChoosePython);
    els.btnResetPython.addEventListener('click', handleResetPython);
    els.btnChooseLogDir.addEventListener('click', handleChooseLogDir);
    els.btnResetLogDir.addEventListener('click', handleResetLogDir);
    els.optLogLevel.addEventListener('change', () => {
      updateLogLevel(els.optLogLevel.value);
    });
    els.btnCheckEnv.addEventListener('click', checkEnvironment);
    els.btnRunDiagnostics.addEventListener('click', handleRunDiagnostics);
    els.optMonitorEnabled.addEventListener('change', () => {
      updateMonitorEnabled(els.optMonitorEnabled.checked);
    });
    for (const tab of els.settingsTabs) {
      tab.addEventListener('click', () => {
        selectSettingsTab(tab.dataset.settingsTab);
      });
      tab.addEventListener('keydown', (event) => {
        if (
          event.key !== 'ArrowLeft' &&
          event.key !== 'ArrowRight' &&
          event.key !== 'Home' &&
          event.key !== 'End'
        ) {
          return;
        }
        const tabs = els.settingsTabs;
        const index = tabs.indexOf(tab);
        if (index < 0) return;
        event.preventDefault();
        let next;
        if (event.key === 'Home') {
          next = tabs[0];
        } else if (event.key === 'End') {
          next = tabs[tabs.length - 1];
        } else {
          const delta = event.key === 'ArrowRight' ? 1 : -1;
          next = tabs[(index + delta + tabs.length) % tabs.length];
        }
        selectSettingsTab(next.dataset.settingsTab);
        next.focus();
      });
    }
    els.settingsDialog.addEventListener('close', () => {
      setSettingsError('');
      setLogSettingsError('');
      if (!els.settingsDialog.open) restoreSettingsFocus();
    });
    els.settingsDialog.addEventListener('click', (event) => {
      if (event.target === els.settingsDialog) closeSettings();
    });

    els.btnConflictCancel.addEventListener('click', cancelConflictDialog);
    els.btnConflictConfirm.addEventListener('click', confirmConflict);
    els.conflictDialog.addEventListener('cancel', (event) => {
      if (runtime.conflictBusy) {
        event.preventDefault();
        return;
      }
      runtime.pendingConflictPayload = null;
    });
    els.conflictDialog.addEventListener('close', () => {
      if (!runtime.conflictBusy) runtime.pendingConflictPayload = null;
    });
  }

  // ---------------------------------------------------------------------------
  // Bootstrap

  async function init() {
    if (!api) {
      showToast('应用桥接未加载，请通过 Electron 启动。', 'error');
      return;
    }

    api.onState((snapshot) => {
      applyState(snapshot);
    });
    api.onLogsReset(() => {
      resetLogs();
    });
    // Main process batches log entries per tick for high-volume output.
    api.onLog((entries) => {
      appendLogEntries(Array.isArray(entries) ? entries : [entries]);
    });
    if (typeof api.onMonitor === 'function') {
      api.onMonitor((payload) => {
        runtime.monitor = payload && typeof payload === 'object' ? payload : null;
        renderMonitor();
      });
    }

    try {
      const result = await api.getState();
      if (!result || !result.state) {
        throw new Error(result && result.error ? result.error : '无法读取应用状态');
      }
      const initial = result.state;

      if (!runtime.catalogReady && initial.catalog) setupCatalog(initial.catalog);
      if (!runtime.snapshot || (initial.revision || 0) >= runtime.revision) {
        if (typeof initial.revision === 'number') {
          runtime.revision = Math.max(runtime.revision, initial.revision);
        }
        runtime.snapshot = initial;
      }

      if (!runtime.logEventsSeen) {
        setLogsSnapshot(initial.logs || []);
      }
      render();
    } catch (error) {
      showToast(
        `无法连接应用核心：${error && error.message ? error.message : '未知错误'}`,
        'error'
      );
    }
  }

  bindEvents();
  window.setInterval(updateElapsed, 500);
  init();
})();
