'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { SettingsStore, SETTINGS_VERSION } = require('../main/settings');

function makeStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'whisperx-settings-test-'));
  const filePath = path.join(dir, 'nested', 'settings.json');
  return {
    dir,
    filePath,
    store: new SettingsStore(filePath),
    cleanup() {
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('settings default to auto-detection and enabled monitor when no file exists', () => {
  const ctx = makeStore();
  try {
    assert.deepEqual(ctx.store.load(), {
      pythonPath: null,
      monitorEnabled: true,
      logDir: null,
      logLevel: 'info',
    });
  } finally {
    ctx.cleanup();
  }
});

test('settings persist normalized Python, monitor and logging values', () => {
  const ctx = makeStore();
  try {
    const custom = path.resolve(ctx.dir, 'env', 'python.exe');
    const customLogDir = path.resolve(ctx.dir, 'custom-logs', '..', 'custom-logs');
    const saved = ctx.store.save({
      pythonPath: custom,
      monitorEnabled: false,
      logDir: customLogDir,
      logLevel: 'debug',
      hfToken: 'must-not-be-written',
    });
    assert.deepEqual(saved, {
      pythonPath: path.normalize(custom),
      monitorEnabled: false,
      logDir: path.normalize(customLogDir),
      logLevel: 'debug',
    });
    assert.deepEqual(ctx.store.load(), {
      pythonPath: path.normalize(custom),
      monitorEnabled: false,
      logDir: path.normalize(customLogDir),
      logLevel: 'debug',
    });

    const raw = JSON.parse(fs.readFileSync(ctx.filePath, 'utf8'));
    assert.deepEqual(raw, {
      version: SETTINGS_VERSION,
      pythonPath: path.normalize(custom),
      monitorEnabled: false,
      logDir: path.normalize(customLogDir),
      logLevel: 'debug',
    });
    assert.equal(raw.hfToken, undefined);

    const cleared = ctx.store.save({
      pythonPath: null,
      monitorEnabled: true,
      logDir: null,
      logLevel: 'info',
    });
    assert.deepEqual(cleared, {
      pythonPath: null,
      monitorEnabled: true,
      logDir: null,
      logLevel: 'info',
    });
    assert.deepEqual(ctx.store.load(), {
      pythonPath: null,
      monitorEnabled: true,
      logDir: null,
      logLevel: 'info',
    });
  } finally {
    ctx.cleanup();
  }
});

test('settings normalize missing and invalid monitor values to enabled', () => {
  const ctx = makeStore();
  try {
    fs.mkdirSync(path.dirname(ctx.filePath), { recursive: true });

    const defaults = { pythonPath: null, monitorEnabled: true, logDir: null, logLevel: 'info' };
    fs.writeFileSync(
      ctx.filePath,
      JSON.stringify({ version: SETTINGS_VERSION, pythonPath: null }),
      'utf8'
    );
    assert.deepEqual(ctx.store.load(), defaults);

    fs.writeFileSync(
      ctx.filePath,
      JSON.stringify({
        version: SETTINGS_VERSION,
        monitorEnabled: 'false',
        logDir: 'relative/logs',
        logLevel: 'verbose',
      }),
      'utf8'
    );
    assert.deepEqual(ctx.store.load(), defaults);

    const saved = ctx.store.save({
      pythonPath: null,
      monitorEnabled: 'nope',
      logDir: '',
      logLevel: 'trace',
    });
    assert.deepEqual(saved, defaults);
    assert.deepEqual(ctx.store.load(), defaults);
  } finally {
    ctx.cleanup();
  }
});

test('settings ignore corrupt files and non-absolute paths', () => {
  const ctx = makeStore();
  try {
    fs.mkdirSync(path.dirname(ctx.filePath), { recursive: true });
    const defaults = { pythonPath: null, monitorEnabled: true, logDir: null, logLevel: 'info' };
    fs.writeFileSync(ctx.filePath, '{broken json', 'utf8');
    assert.deepEqual(ctx.store.load(), defaults);

    fs.writeFileSync(ctx.filePath, JSON.stringify({ pythonPath: 'relative/python' }), 'utf8');
    assert.deepEqual(ctx.store.load(), defaults);

    fs.writeFileSync(ctx.filePath, JSON.stringify(['not', 'an', 'object']), 'utf8');
    assert.deepEqual(ctx.store.load(), defaults);
  } finally {
    ctx.cleanup();
  }
});
