'use strict';

const fs = require('node:fs');
const path = require('node:path');

const { LOG_LEVELS } = require('./catalog');
const DEFAULT_LOG_LEVEL = 'info';
const LEVEL_WEIGHTS = Object.freeze({
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
});

function normalizeLogLevel(value) {
  return typeof value === 'string' && LOG_LEVELS.includes(value)
    ? value
    : DEFAULT_LOG_LEVEL;
}

function pad(value, length = 2) {
  return String(value).padStart(length, '0');
}

function normalizeDate(value) {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? new Date() : date;
}

/** Local calendar date, not UTC, so files roll over at local midnight. */
function formatLogDate(date = new Date()) {
  const value = normalizeDate(date);
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
}

function formatLogTimestamp(date = new Date()) {
  const value = normalizeDate(date);
  return `${formatLogDate(value)} ${pad(value.getHours())}:${pad(value.getMinutes())}:${pad(
    value.getSeconds()
  )}.${pad(value.getMilliseconds(), 3)}`;
}

function resolveLogFilePath(dir, date = new Date()) {
  return path.join(dir, `${formatLogDate(date)}.log`);
}

function resolveDefaultLogDir({ isPackaged, executablePath, projectRoot }) {
  const base = isPackaged ? path.dirname(executablePath) : projectRoot;
  return path.join(base, 'logs');
}

function describeError(error) {
  if (!error) return '未知错误';
  if (typeof error === 'string') return error;
  if (typeof error.message === 'string' && error.message.trim()) return error.message;
  return String(error);
}

class AppLogger {
  constructor({ dir, level, now, fsImpl, onStatusChange } = {}) {
    this.fs = fsImpl || fs;
    this.now = typeof now === 'function' ? now : () => Date.now();
    this.onStatusChange = typeof onStatusChange === 'function' ? onStatusChange : null;
    this.dir = this._normalizeDir(dir);
    this.level = normalizeLogLevel(level);
    this._fd = null;
    this._openDate = null;
    this._error = null;
    this._lastConsoleError = null;
  }

  _normalizeDir(dir) {
    if (typeof dir !== 'string' || dir.trim() === '' || !path.isAbsolute(dir)) {
      throw new TypeError('AppLogger requires an absolute log directory.');
    }
    return path.normalize(dir);
  }

  _currentDate() {
    try {
      return normalizeDate(this.now());
    } catch {
      return new Date();
    }
  }

  _notify(error) {
    if (!this.onStatusChange) return;
    try {
      this.onStatusChange({ error });
    } catch {
      // A status listener must never turn logging into a throwing operation.
    }
  }

  _setError(message) {
    const next = message ? String(message) : null;
    if (next === this._error) return;
    this._error = next;
    if (next) {
      if (this._lastConsoleError !== next) {
        this._lastConsoleError = next;
        try {
          // eslint-disable-next-line no-console
          console.error(`[logger] 日志文件写入失败：${next}`);
        } catch {
          // Console output is best-effort too.
        }
      }
    } else {
      this._lastConsoleError = null;
    }
    this._notify(next);
  }

  _closeHandle() {
    if (this._fd === null) return;
    const fd = this._fd;
    this._fd = null;
    try {
      this.fs.closeSync(fd);
    } catch {
      // Nothing useful can be done while closing a failed log handle.
    }
  }

  _openHandle(date, dateKey) {
    if (this._fd !== null && this._openDate === dateKey) return this._fd;
    this._closeHandle();
    if (typeof this.fs.mkdirSync === 'function') {
      this.fs.mkdirSync(this.dir, { recursive: true });
    }
    const filePath = resolveLogFilePath(this.dir, date);
    const fd = this.fs.openSync(filePath, 'a');
    this._fd = fd;
    this._openDate = dateKey;
    return fd;
  }

  configure({ dir, level } = {}) {
    if (dir !== undefined) {
      const nextDir = this._normalizeDir(dir);
      if (nextDir !== this.dir) {
        this._closeHandle();
        this.dir = nextDir;
        this._openDate = null;
        this._lastConsoleError = null;
        if (this._error) this._setError(null);
      }
    }
    if (level !== undefined) this.level = normalizeLogLevel(level);
    return this.getStatus();
  }

  getStatus() {
    const date = this._currentDate();
    return {
      dir: this.dir,
      level: this.level,
      filePath: resolveLogFilePath(this.dir, date),
      error: this._error,
    };
  }

  _write(level, scope, message) {
    if (LEVEL_WEIGHTS[level] < LEVEL_WEIGHTS[this.level]) return;
    const date = this._currentDate();
    const dateKey = formatLogDate(date);
    const body = message === undefined || message === null ? '' : String(message);
    const line = `${formatLogTimestamp(date)} [${level.toUpperCase()}] [${String(
      scope === undefined || scope === null ? '' : scope
    )}] ${body}\n`;

    try {
      const fd = this._openHandle(date, dateKey);
      this.fs.writeSync(fd, Buffer.from(line, 'utf8'));
      if (this._error) this._setError(null);
    } catch (error) {
      this._closeHandle();
      this._openDate = null;
      this._setError(describeError(error));
    }
  }

  debug(scope, message) {
    this._write('debug', scope, message);
  }

  info(scope, message) {
    this._write('info', scope, message);
  }

  warn(scope, message) {
    this._write('warn', scope, message);
  }

  error(scope, message) {
    this._write('error', scope, message);
  }

  close() {
    this._closeHandle();
    this._openDate = null;
  }
}

module.exports = {
  LOG_LEVELS,
  DEFAULT_LOG_LEVEL,
  normalizeLogLevel,
  formatLogDate,
  formatLogTimestamp,
  resolveLogFilePath,
  resolveDefaultLogDir,
  AppLogger,
};
