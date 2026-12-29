'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { normalizeLogLevel } = require('./logger');

const SETTINGS_VERSION = 1;

function normalizeMonitorEnabled(value) {
  return typeof value === 'boolean' ? value : true;
}

function normalizeLogDir(value) {
  return typeof value === 'string' && value.trim() !== '' && path.isAbsolute(value)
    ? path.normalize(value)
    : null;
}

function defaultSettings() {
  return { pythonPath: null, monitorEnabled: true, logDir: null, logLevel: 'info' };
}

class SettingsStore {
  constructor(filePath, fsImpl = fs) {
    this.filePath = filePath;
    this.fsImpl = fsImpl;
  }

  load() {
    try {
      const raw = this.fsImpl.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const pythonPath =
          typeof parsed.pythonPath === 'string' &&
          parsed.pythonPath.trim() !== '' &&
          path.isAbsolute(parsed.pythonPath)
            ? path.normalize(parsed.pythonPath)
            : null;
        const monitorEnabled = normalizeMonitorEnabled(parsed.monitorEnabled);
        const logDir = normalizeLogDir(parsed.logDir);
        const logLevel = normalizeLogLevel(parsed.logLevel);
        return { pythonPath, monitorEnabled, logDir, logLevel };
      }
    } catch {
      // Missing or unreadable settings fall back to auto discovery.
    }
    return defaultSettings();
  }

  save(settings) {
    const pythonPath =
      settings &&
      typeof settings.pythonPath === 'string' &&
      settings.pythonPath.trim() !== '' &&
      path.isAbsolute(settings.pythonPath)
        ? path.normalize(settings.pythonPath)
        : null;
    const monitorEnabled = normalizeMonitorEnabled(settings && settings.monitorEnabled);
    const logDir = normalizeLogDir(settings && settings.logDir);
    const logLevel = normalizeLogLevel(settings && settings.logLevel);

    this.fsImpl.mkdirSync(path.dirname(this.filePath), { recursive: true });
    this.fsImpl.writeFileSync(
      this.filePath,
      `${JSON.stringify(
        { version: SETTINGS_VERSION, pythonPath, monitorEnabled, logDir, logLevel },
        null,
        2
      )}\n`,
      'utf8'
    );
    return { pythonPath, monitorEnabled, logDir, logLevel };
  }
}

module.exports = { SettingsStore, SETTINGS_VERSION };
