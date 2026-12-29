'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  AppLogger,
  DEFAULT_LOG_LEVEL,
  LOG_LEVELS,
  normalizeLogLevel,
  formatLogDate,
  resolveLogFilePath,
  resolveDefaultLogDir,
} = require('../main/logger');

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'whisperx-logger-test-'));
}

test('logger helpers normalize levels, dates and default directories', () => {
  assert.deepEqual([...LOG_LEVELS], ['debug', 'info', 'warn', 'error']);
  assert.equal(DEFAULT_LOG_LEVEL, 'info');
  assert.equal(normalizeLogLevel('debug'), 'debug');
  assert.equal(normalizeLogLevel('warn'), 'warn');
  assert.equal(normalizeLogLevel('verbose'), 'info');
  assert.equal(normalizeLogLevel(null), 'info');
  assert.equal(normalizeLogLevel(3), 'info');

  assert.throws(() => new AppLogger({}), TypeError);
  assert.throws(() => new AppLogger({ dir: 'relative/logs' }), TypeError);

  const localDate = new Date(2026, 0, 2, 3, 4, 5);
  assert.equal(formatLogDate(localDate), '2026-01-02');
  assert.equal(
    resolveLogFilePath(path.join('some', 'logs'), localDate),
    path.join('some', 'logs', '2026-01-02.log')
  );

  const projectRoot = path.join(os.tmpdir(), 'whisperx-dev-root');
  const executablePath = path.join(os.tmpdir(), 'whisperx-install', 'WhisperX.exe');
  assert.equal(
    resolveDefaultLogDir({ isPackaged: false, executablePath, projectRoot }),
    path.join(projectRoot, 'logs')
  );
  assert.equal(
    resolveDefaultLogDir({ isPackaged: true, executablePath, projectRoot }),
    path.join(path.dirname(executablePath), 'logs')
  );
});

test('AppLogger writes local daily files, appends, switches days and directories', () => {
  const root = makeTempDir();
  const dir = path.join(root, 'logs');
  const nextDir = path.join(root, 'other-logs');
  let current = new Date(2026, 11, 29, 23, 59, 58, 10);
  const notices = [];
  const logger = new AppLogger({
    dir,
    level: 'debug',
    now: () => current,
    onStatusChange: (payload) => notices.push(payload),
  });

  try {
    logger.info('task', '开始转写 demo');
    const day1 = path.join(dir, '2026-12-29.log');
    assert.equal(fs.existsSync(day1), true);
    assert.equal(logger.getStatus().filePath, day1);
    assert.equal(logger.getStatus().dir, dir);
    assert.equal(logger.getStatus().level, 'debug');

    logger.error('task', 'line1\nstack line');
    const first = fs.readFileSync(day1, 'utf8');
    assert.ok(first.includes('2026-12-29 23:59:58.010 [INFO] [task] 开始转写 demo\n'));
    assert.ok(first.includes('2026-12-29 23:59:58.010 [ERROR] [task] line1\nstack line\n'));
    assert.equal((first.match(/\[INFO\]/g) || []).length, 1);
    assert.equal((first.match(/\[ERROR\]/g) || []).length, 1);

    current = new Date(2026, 11, 29, 23, 59, 59, 999);
    logger.warn('cli', 'same day');
    const appended = fs.readFileSync(day1, 'utf8');
    assert.ok(appended.startsWith(first));
    assert.ok(appended.endsWith('2026-12-29 23:59:59.999 [WARN] [cli] same day\n'));

    current = new Date(2026, 11, 30, 0, 0, 0, 5);
    logger.info('app', 'new day');
    const day2 = path.join(dir, '2026-12-30.log');
    assert.equal(fs.existsSync(day2), true);
    assert.equal(fs.readFileSync(day1, 'utf8'), appended);
    assert.ok(fs.readFileSync(day2, 'utf8').includes('2026-12-30 00:00:00.005 [INFO] [app] new day\n'));
    assert.equal(logger.getStatus().filePath, day2);

    logger.configure({ dir: nextDir, level: 'debug' });
    logger.info('app', 'moved');
    assert.equal(logger.getStatus().dir, nextDir);
    assert.equal(fs.readFileSync(day1, 'utf8'), appended);
    assert.ok(
      fs.readFileSync(path.join(nextDir, '2026-12-30.log'), 'utf8').includes('[INFO] [app] moved\n')
    );
    assert.deepEqual(notices, []);
  } finally {
    logger.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('AppLogger filters by threshold and does not create files for dropped levels', () => {
  const root = makeTempDir();
  const dir = path.join(root, 'threshold');
  const emptyDir = path.join(root, 'empty');
  const fixed = () => new Date(2026, 11, 29, 10, 0, 0, 0);
  const logger = new AppLogger({ dir, level: 'warn', now: fixed });
  const quiet = new AppLogger({ dir: emptyDir, level: 'error', now: fixed });

  try {
    logger.debug('app', 'd1');
    logger.info('app', 'i1');
    logger.warn('app', 'w1');
    logger.error('app', 'e1');
    const filePath = resolveLogFilePath(dir, fixed());
    let lines = fs.readFileSync(filePath, 'utf8').trimEnd().split('\n');
    assert.equal(lines.length, 2);
    assert.match(lines[0], /\[WARN\] \[app\] w1$/);
    assert.match(lines[1], /\[ERROR\] \[app\] e1$/);

    logger.configure({ level: 'debug' });
    logger.debug('app', 'd2');
    logger.configure({ level: 'error' });
    logger.info('app', 'i2');
    logger.warn('app', 'w2');
    logger.error('app', 'e2');
    lines = fs.readFileSync(filePath, 'utf8').trimEnd().split('\n');
    assert.deepEqual(
      lines.map((line) => line.replace(/^.*\[([A-Z]+)\] \[app\] /, '$1: ')),
      ['WARN: w1', 'ERROR: e1', 'DEBUG: d2', 'ERROR: e2']
    );

    quiet.debug('app', 'dropped');
    quiet.info('app', 'dropped');
    assert.equal(fs.existsSync(resolveLogFilePath(emptyDir, fixed())), false);
  } finally {
    logger.close();
    quiet.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('AppLogger never throws on write failures, notifies once per distinct error and recovers', () => {
  const root = makeTempDir();
  const dir = path.join(root, 'logs');
  const fixed = () => new Date(2026, 11, 29, 12, 0, 0, 0);
  const notices = [];
  const consoleCalls = [];
  const originalConsoleError = console.error;
  let writeFailures = 2;
  const flakyFs = {
    ...fs,
    writeSync(...args) {
      if (writeFailures > 0) {
        writeFailures -= 1;
        throw new Error('disk full');
      }
      return fs.writeSync(...args);
    },
  };
  const logger = new AppLogger({
    dir,
    level: 'info',
    now: fixed,
    fsImpl: flakyFs,
    onStatusChange: (payload) => notices.push(payload),
  });

  console.error = (...args) => {
    consoleCalls.push(args.join(' '));
  };
  try {
    assert.doesNotThrow(() => logger.info('app', 'first'));
    const failed = logger.getStatus().error;
    assert.ok(failed);
    assert.match(failed, /disk full/);
    assert.deepEqual(notices, [{ error: failed }]);
    assert.equal(consoleCalls.length, 1);

    assert.doesNotThrow(() => logger.info('app', 'second'));
    assert.equal(logger.getStatus().error, failed);
    assert.equal(notices.length, 1);
    assert.equal(consoleCalls.length, 1);

    logger.info('app', 'recovered');
    assert.equal(logger.getStatus().error, null);
    assert.deepEqual(notices, [{ error: failed }, { error: null }]);
    assert.ok(
      fs
        .readFileSync(resolveLogFilePath(dir, fixed()), 'utf8')
        .includes('[INFO] [app] recovered\n')
    );

    let failNext = true;
    const failingFs = {
      ...fs,
      openSync(...args) {
        if (failNext) {
          failNext = false;
          const error = new Error('permission denied');
          error.code = 'EACCES';
          throw error;
        }
        return fs.openSync(...args);
      },
    };
    const blocked = new AppLogger({
      dir: path.join(root, 'blocked'),
      level: 'info',
      now: fixed,
      fsImpl: failingFs,
    });
    assert.doesNotThrow(() => blocked.info('app', 'blocked-write'));
    assert.match(blocked.getStatus().error, /permission denied/);
    blocked.info('app', 'unblocked');
    assert.equal(blocked.getStatus().error, null);
    assert.ok(
      fs
        .readFileSync(resolveLogFilePath(path.join(root, 'blocked'), fixed()), 'utf8')
        .includes('[INFO] [app] unblocked\n')
    );
    blocked.close();
  } finally {
    console.error = originalConsoleError;
    logger.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
