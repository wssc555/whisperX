'use strict';

const { contextBridge, ipcRenderer } = require('electron');

function invoke(channel, ...args) {
  return ipcRenderer.invoke(channel, ...args);
}

function subscribe(channel, callback) {
  if (typeof callback !== 'function') return () => {};
  const listener = (_event, payload) => {
    callback(payload);
  };
  ipcRenderer.on(channel, listener);
  return () => {
    ipcRenderer.removeListener(channel, listener);
  };
}

// Narrow, explicit API. No raw ipcRenderer, fs, path, or child_process access.
const api = Object.freeze({
  getState: () => invoke('app:get-state'),
  selectAudio: () => invoke('app:select-audio'),
  selectOutputDir: () => invoke('app:select-output-dir'),
  resetOutputDir: () => invoke('app:reset-output-dir'),
  choosePython: () => invoke('app:choose-python'),
  resetPython: () => invoke('app:reset-python'),
  checkEnvironment: () => invoke('app:check-environment'),
  setMonitorEnabled: (enabled) => invoke('app:set-monitor-enabled', enabled),
  runDiagnostics: () => invoke('app:run-diagnostics'),
  chooseLogDir: () => invoke('app:choose-log-dir'),
  resetLogDir: () => invoke('app:reset-log-dir'),
  setLogLevel: (level) => invoke('app:set-log-level', level),
  startTask: (payload) => invoke('app:start-task', payload),
  stopTask: () => invoke('app:stop-task'),
  openOutputDir: () => invoke('app:open-output-dir'),
  onState: (callback) => subscribe('ui:state', callback),
  onLog: (callback) => subscribe('ui:log', callback),
  onLogsReset: (callback) => subscribe('ui:logs-reset', callback),
  onMonitor: (callback) => subscribe('ui:monitor', callback),
});

contextBridge.exposeInMainWorld('whisperx', api);
