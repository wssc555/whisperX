'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  PROBE_MARKER,
  PYTHON_PROBE_SCRIPT,
  resolvePython,
  buildTaskEnvironment,
  runCommand,
  terminateActiveCommands,
  checkEnvironment,
  checkNvidiaSmi,
  runDiagnostics,
  parseProbe,
  parseFfmpegVersion,
} = require('../main/environment');

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'whisperx-env-test-'));
}

function okFfmpeg(version = '7.1-test') {
  return {
    stdout: `ffmpeg version ${version} Copyright (c) 2000-2026 the FFmpeg developers\nbuilt with clang\n`,
    stderr: '',
    code: 0,
    errorCode: null,
    timedOut: false,
    message: null,
  };
}

function probeOk(info = {}) {
  const payload = {
    python: '3.10.22',
    ok: true,
    whisperx_version: '3.8.7rc1',
    ...info,
  };
  return {
    stdout: `some warning line\n${PROBE_MARKER}${JSON.stringify(payload)}\n`,
    stderr: '',
    code: 0,
    errorCode: null,
    timedOut: false,
    message: null,
  };
}

test('resolvePython prefers the project venv over PATH', () => {
  const root = makeTempDir();
  try {
    const isWindows = process.platform === 'win32';
    const venvPython = path.join(
      root,
      '.venv',
      isWindows ? 'Scripts' : 'bin',
      isWindows ? 'python.exe' : 'python'
    );
    fs.mkdirSync(path.dirname(venvPython), { recursive: true });
    fs.writeFileSync(venvPython, '');

    const binDir = path.join(root, 'bin');
    fs.mkdirSync(binDir);
    const pathPython = path.join(binDir, isWindows ? 'python.exe' : 'python3');
    fs.writeFileSync(pathPython, '');

    const resolved = resolvePython({
      projectRoot: root,
      env: { PATH: binDir },
      platform: process.platform,
    });
    assert.equal(resolved.path, venvPython);
    assert.equal(resolved.source, 'auto');
    assert.equal(resolved.found, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('resolvePython skips the Microsoft Store WindowsApps stub on Windows', () => {
  const root = makeTempDir();
  try {
    fs.mkdirSync(path.join(root, 'WindowsApps'), { recursive: true });
    fs.writeFileSync(path.join(root, 'WindowsApps', 'python.exe'), '');
    fs.mkdirSync(path.join(root, 'real-bin'), { recursive: true });
    fs.writeFileSync(path.join(root, 'real-bin', 'python.exe'), '');

    const stubDir = path.win32.join(root, 'WindowsApps');
    const realDir = path.win32.join(root, 'real-bin');
    const resolved = resolvePython({
      projectRoot: root,
      env: { PATH: `${stubDir};${realDir}` },
      platform: 'win32',
    });
    assert.equal(resolved.path, path.win32.join(realDir, 'python.exe'));
    assert.equal(resolved.source, 'auto');
    assert.equal(resolved.found, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('resolvePython falls back to PATH and reports missing interpreters', () => {
  const root = makeTempDir();
  try {
    const isWindows = process.platform === 'win32';
    const binDir = path.join(root, 'bin');
    fs.mkdirSync(binDir);
    const pathPython = path.join(binDir, isWindows ? 'python.exe' : 'python3');
    fs.writeFileSync(pathPython, '');

    const fromPath = resolvePython({
      projectRoot: root,
      env: { PATH: binDir },
      platform: process.platform,
    });
    assert.equal(fromPath.path, pathPython);
    assert.equal(fromPath.source, 'auto');
    assert.equal(fromPath.found, true);

    const missing = resolvePython({
      projectRoot: root,
      env: { PATH: path.join(root, 'does-not-exist') },
      platform: process.platform,
    });
    assert.equal(missing.path, null);
    assert.equal(missing.source, 'missing');
    assert.equal(missing.found, false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('resolvePython preserves an explicit custom path even when it is missing', () => {
  const root = makeTempDir();
  try {
    const isWindows = process.platform === 'win32';
    const customPython = path.join(root, 'custom', isWindows ? 'python.exe' : 'python');
    fs.mkdirSync(path.dirname(customPython), { recursive: true });
    fs.writeFileSync(customPython, '');

    const existing = resolvePython({
      projectRoot: root,
      customPath: customPython,
      env: {},
      platform: process.platform,
    });
    assert.equal(existing.path, path.resolve(customPython));
    assert.equal(existing.source, 'custom');
    assert.equal(existing.found, true);

    const missingPath = path.join(root, 'gone', 'python.exe');
    const missing = resolvePython({
      projectRoot: root,
      customPath: missingPath,
      env: {},
      platform: process.platform,
    });
    assert.equal(missing.path, path.resolve(missingPath));
    assert.equal(missing.source, 'custom');
    assert.equal(missing.found, false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('buildTaskEnvironment forces unbuffered UTF-8 child output and drops python overrides', () => {
  const env = buildTaskEnvironment({
    PATH: 'x',
    CUSTOM: '1',
    PYTHONPATH: 'stray/modules',
    PYTHONHOME: 'stray/home',
  });
  assert.equal(env.PATH, 'x');
  assert.equal(env.CUSTOM, '1');
  assert.equal(env.PYTHONUNBUFFERED, '1');
  assert.equal(env.PYTHONIOENCODING, 'utf-8');
  assert.equal(env.PYTHONUTF8, '1');
  assert.equal('PYTHONPATH' in env, false);
  assert.equal('PYTHONHOME' in env, false);
  assert.ok(PYTHON_PROBE_SCRIPT.includes('importlib.import_module'));
  assert.ok(PYTHON_PROBE_SCRIPT.includes('whisperx.__main__'));
});

test('parseProbe and parseFfmpegVersion read marker output safely', () => {
  const parsed = parseProbe(
    `noise\n${PROBE_MARKER}${JSON.stringify({ python: '3.10', ok: true })}\nmore noise\n`
  );
  assert.deepEqual(parsed, { python: '3.10', ok: true });
  assert.equal(parseProbe('no marker at all'), null);
  assert.equal(parseProbe(`${PROBE_MARKER}{broken json\n`), null);

  assert.equal(
    parseFfmpegVersion('ffmpeg version 8.1.1-full_build-www.gyan.dev Copyright (c) 2000-2026\n'),
    '8.1.1-full_build-www.gyan.dev'
  );
  assert.equal(parseFfmpegVersion('unexpected output'), null);
});

test('checkEnvironment succeeds when Python, WhisperX CLI and ffmpeg are usable', async () => {
  const calls = [];
  const runner = async (command, args, options) => {
    calls.push({ command, args, options });
    if (command === 'ffmpeg') return okFfmpeg();
    return probeOk();
  };

  const projectRoot = makeTempDir();
  try {
    const result = await checkEnvironment({
      pythonPath: 'C:/fake/python.exe',
      projectRoot,
      env: { PATH: 'C:/fake/bin' },
      runner,
    });

    assert.equal(result.ok, true);
    assert.equal(result.python.ok, true);
    assert.equal(result.python.version, '3.10.22');
    assert.equal(result.whisperx.ok, true);
    assert.equal(result.whisperx.version, '3.8.7rc1');
    assert.equal(result.ffmpeg.ok, true);
    assert.equal(result.ffmpeg.version, '7.1-test');
    assert.equal(result.message, '本地环境已就绪。');
    assert.ok(result.checkedAt);

    const pythonCall = calls.find((call) => call.command === 'C:/fake/python.exe');
    assert.ok(pythonCall);
    assert.deepEqual(pythonCall.args.slice(0, 2), ['-u', '-c']);
    assert.equal(pythonCall.args[2], PYTHON_PROBE_SCRIPT);
    assert.equal(pythonCall.options.cwd, projectRoot);
    assert.equal(pythonCall.options.env.PYTHONUTF8, '1');
    assert.ok(!pythonCall.args.join(' ').includes('transcribe('));

    const ffmpegCall = calls.find((call) => call.command === 'ffmpeg');
    assert.ok(ffmpegCall);
    assert.deepEqual(ffmpegCall.args, ['-version']);
    assert.equal(ffmpegCall.options.cwd, projectRoot);
  } finally {
    fs.rmSync(projectRoot, { recursive: true, force: true });
  }
});

test('checkEnvironment identifies a Python interpreter that cannot import WhisperX', async () => {
  const runner = async (command) => {
    if (command === 'ffmpeg') return okFfmpeg();
    return probeOk({
      ok: false,
      error: "ModuleNotFoundError: No module named 'torch'",
      whisperx_version: null,
    });
  };
  const result = await checkEnvironment({
    pythonPath: 'C:/env/python.exe',
    projectRoot: process.cwd(),
    runner,
  });

  assert.equal(result.ok, false);
  assert.equal(result.python.ok, true);
  assert.equal(result.python.version, '3.10.22');
  assert.equal(result.whisperx.ok, false);
  assert.match(result.whisperx.error, /无法导入 WhisperX CLI/);
  assert.match(result.whisperx.error, /ModuleNotFoundError/);
  assert.equal(result.ffmpeg.ok, true);
  assert.equal(result.message.includes('Python 不可用'), false);
});

test('checkEnvironment reports missing Python and missing ffmpeg with actionable errors', async () => {
  const pythonMissingRunner = async (command) => {
    if (command === 'ffmpeg') return okFfmpeg();
    return {
      stdout: '',
      stderr: '',
      code: null,
      errorCode: 'ENOENT',
      timedOut: false,
      message: 'spawn python ENOENT',
    };
  };
  const noPython = await checkEnvironment({
    pythonPath: 'C:/missing/python.exe',
    projectRoot: process.cwd(),
    runner: pythonMissingRunner,
  });
  assert.equal(noPython.ok, false);
  assert.equal(noPython.python.ok, false);
  assert.equal(noPython.whisperx.ok, false);
  assert.match(noPython.python.error, /找不到 Python 可执行文件/);
  assert.match(noPython.message, /找不到 Python/);
  assert.equal(noPython.ffmpeg.ok, true);

  const ffmpegMissingRunner = async (command) => {
    if (command === 'ffmpeg') {
      return {
        stdout: '',
        stderr: '',
        code: null,
        errorCode: 'ENOENT',
        timedOut: false,
        message: 'spawn ffmpeg ENOENT',
      };
    }
    return probeOk();
  };
  const noFfmpeg = await checkEnvironment({
    pythonPath: 'C:/env/python.exe',
    projectRoot: process.cwd(),
    runner: ffmpegMissingRunner,
  });
  assert.equal(noFfmpeg.ok, false);
  assert.equal(noFfmpeg.python.ok, true);
  assert.equal(noFfmpeg.whisperx.ok, true);
  assert.equal(noFfmpeg.ffmpeg.ok, false);
  assert.match(noFfmpeg.ffmpeg.error, /未找到 ffmpeg/);
  assert.match(noFfmpeg.message, /未找到 ffmpeg/);
});

test('checkEnvironment handles timeouts and a completely missing interpreter path', async () => {
  const calls = [];
  const runner = async (command) => {
    calls.push(command);
    if (command === 'ffmpeg') return okFfmpeg();
    return {
      stdout: '',
      stderr: '',
      code: null,
      errorCode: null,
      timedOut: true,
      message: 'Command timed out',
    };
  };

  const timedOut = await checkEnvironment({
    pythonPath: 'C:/slow/python.exe',
    projectRoot: process.cwd(),
    env: {},
    runner,
    pythonTimeoutMs: 30000,
  });
  assert.equal(timedOut.ok, false);
  assert.match(timedOut.python.error, /超时/);
  assert.match(timedOut.python.error, /30 秒/);

  calls.length = 0;
  const noPath = await checkEnvironment({
    pythonPath: null,
    projectRoot: process.cwd(),
    env: {},
    runner,
  });
  assert.deepEqual(calls, ['ffmpeg']);
  assert.equal(noPath.ok, false);
  assert.equal(noPath.python.path, undefined);
  assert.equal(noPath.python.ok, false);
  assert.match(noPath.python.error, /未找到 Python 解释器/);
});

test('runDiagnostics reports seven items for a healthy environment without exposing HF_TOKEN', async () => {
  const dir = makeTempDir();
  const secret = 'hf_test_secret_value_must_not_leak';
  try {
    const runner = async (command) => {
      if (command === 'ffmpeg') return okFfmpeg();
      return probeOk({
        cuda: { available: true, device: 'NVIDIA GeForce RTX 3070', error: null },
        hf_token_set: true,
      });
    };
    const report = await runDiagnostics({
      pythonPath: 'C:/fake/python.exe',
      projectRoot: dir,
      outputDir: dir,
      env: { PATH: 'C:/fake/bin', HF_TOKEN: secret },
      runner,
      probeNvidiaSmi: async () => ({ available: true, detail: null }),
      statfsImpl: () => ({ bsize: 4096, bavail: 1024 * 1024 }),
    });

    assert.equal(report.items.length, 7);
    assert.deepEqual(
      report.items.map((item) => item.id),
      ['python', 'whisperx', 'ffmpeg', 'cuda', 'nvidia-smi', 'output-dir', 'hf-token']
    );
    assert.equal(report.ok, true);
    assert.equal(report.items.every((item) => item.status === 'ok'), true);
    assert.match(report.items.find((item) => item.id === 'cuda').detail, /RTX 3070/);
    assert.match(report.items.find((item) => item.id === 'hf-token').detail, /已设置/);
    assert.equal(JSON.stringify(report).includes(secret), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('runDiagnostics reports CUDA, ffmpeg and output directory failures with hints', async () => {
  const dir = makeTempDir();
  try {
    const runner = async (command) => {
      if (command === 'ffmpeg') {
        return {
          stdout: '',
          stderr: '',
          code: null,
          errorCode: 'ENOENT',
          timedOut: false,
          message: 'spawn ffmpeg ENOENT',
        };
      }
      return probeOk({
        cuda: { available: false, error: 'RuntimeError: cuDNN failed to initialize', device: null },
        hf_token_set: false,
      });
    };
    const baseOptions = {
      pythonPath: 'C:/fake/python.exe',
      projectRoot: dir,
      outputDir: dir,
      env: { PATH: 'C:/fake/bin' },
      runner,
      probeNvidiaSmi: async () => ({ available: false, detail: '未找到 nvidia-smi' }),
    };

    const report = await runDiagnostics({
      ...baseOptions,
      statfsImpl: () => {
        const error = new Error('statfs not supported');
        error.code = 'ENOSYS';
        throw error;
      },
    });
    const byId = Object.fromEntries(report.items.map((item) => [item.id, item]));
    assert.equal(report.ok, false);
    assert.equal(byId.ffmpeg.status, 'fail');
    assert.ok(byId.ffmpeg.hint);
    assert.equal(byId.cuda.status, 'fail');
    assert.match(byId.cuda.hint, /CUDNN_TROUBLESHOOTING\.md/);
    assert.equal(byId['nvidia-smi'].status, 'warn');
    assert.equal(byId['output-dir'].status, 'skip');
    assert.equal(byId['hf-token'].status, 'warn');

    const filePath = path.join(dir, 'not-a-directory.txt');
    fs.writeFileSync(filePath, 'x', 'utf8');
    const unwritable = await runDiagnostics({
      ...baseOptions,
      outputDir: filePath,
      statfsImpl: () => ({ bsize: 4096, bavail: 1024 }),
    });
    const outputItem = unwritable.items.find((item) => item.id === 'output-dir');
    assert.equal(outputItem.status, 'fail');
    assert.ok(outputItem.hint);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('checkNvidiaSmi reports the actual fractional timeout duration', async () => {
  const result = await checkNvidiaSmi({
    projectRoot: process.cwd(),
    env: {},
    timeoutMs: 1500,
    runner: async () => ({
      stdout: '',
      stderr: '',
      code: null,
      errorCode: null,
      timedOut: true,
      message: null,
    }),
  });
  assert.equal(result.available, false);
  assert.match(result.detail, /超过 1\.5 秒/);
});

test('terminateActiveCommands kills in-flight probe child processes', async () => {
  const startedAt = Date.now();
  const pending = runCommand(process.execPath, ['-e', 'setTimeout(() => {}, 10000);'], {
    timeoutMs: 30000,
  });
  await new Promise((resolve) => setTimeout(resolve, 150));
  terminateActiveCommands();
  const result = await pending;
  assert.equal(result.code === 0, false);
  assert.ok(Date.now() - startedAt < 5000);
});

test('runCommand executes directly with shell disabled and returns captured streams', async () => {
  const result = await runCommand(
    process.execPath,
    ['-e', "process.stdout.write('hello'); process.stderr.write('warn');"],
    { cwd: process.cwd(), env: process.env, timeoutMs: 10000 }
  );
  assert.equal(result.code, 0);
  assert.equal(result.errorCode, null);
  assert.equal(result.timedOut, false);
  assert.equal(result.stdout, 'hello');
  assert.equal(result.stderr, 'warn');

  const missing = await runCommand(
    path.join(os.tmpdir(), 'definitely-missing-python-xyz.exe'),
    ['--version'],
    { cwd: process.cwd(), env: process.env, timeoutMs: 5000 }
  );
  assert.equal(missing.code, null);
  assert.equal(missing.errorCode, 'ENOENT');
});
