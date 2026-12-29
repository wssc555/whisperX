'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const {
  GPU_QUERY_ARGS,
  parseNvidiaSmiOutput,
  formatTimeoutSeconds,
} = require('./monitor');

const PROBE_MARKER = 'WHISPERX_ENV_PROBE=';

// Importing whisperx.__main__ loads the CLI dependencies but does not parse
// arguments, load models, or download weights. The CUDA check only queries
// device availability; HF_TOKEN is reported as a boolean and never printed.
const PYTHON_PROBE_SCRIPT = [
  'import importlib, importlib.metadata, json, os, platform, sys',
  "info = {'python': platform.python_version(), 'executable': sys.executable}",
  "info['hf_token_set'] = bool(os.environ.get('HF_TOKEN', '').strip())",
  'try:',
  "    mod = importlib.import_module('whisperx.__main__')",
  "    cli = getattr(mod, 'cli', None)",
  '    if not callable(cli):',
  "        raise RuntimeError('whisperx.__main__.cli is not callable')",
  '    try:',
  "        info['whisperx_version'] = importlib.metadata.version('whisperx')",
  '    except Exception:',
  "        info['whisperx_version'] = None",
  "    info['ok'] = True",
  'except Exception as exc:',
  "    info['ok'] = False",
  "    info['error'] = type(exc).__name__ + ': ' + str(exc)",
  'try:',
  '    import torch',
  '    cuda_available = bool(torch.cuda.is_available())',
  "    cuda = {'available': cuda_available, 'device': None, 'error': None}",
  '    if cuda_available:',
  '        try:',
  "            cuda['device'] = torch.cuda.get_device_name(0)",
  '        except Exception as exc:',
  "            cuda['error'] = type(exc).__name__ + ': ' + str(exc)",
  '    else:',
  '        try:',
  '            cudnn = getattr(torch.backends, "cudnn", None)',
  '            cuda["cudnn_available"] = bool(cudnn.is_available()) if cudnn is not None else None',
  '        except Exception as exc:',
  "            cuda['cudnn_available'] = None",
  "            cuda['error'] = type(exc).__name__ + ': ' + str(exc)",
  "    info['cuda'] = cuda",
  'except Exception as exc:',
  "    info['cuda'] = {'available': False, 'device': None, 'error': type(exc).__name__ + ': ' + str(exc)}",
  "print('WHISPERX_ENV_PROBE=' + json.dumps(info, ensure_ascii=True))",
].join('\n');

function isFileSync(candidate, fsImpl = fs) {
  try {
    return fsImpl.statSync(candidate).isFile();
  } catch {
    return false;
  }
}

function getPathEnv(env, isWindows) {
  if (!env || typeof env !== 'object') return '';
  if (!isWindows) return typeof env.PATH === 'string' ? env.PATH : '';
  const key = Object.keys(env).find((name) => name.toLowerCase() === 'path');
  return key && typeof env[key] === 'string' ? env[key] : '';
}

function resolveExecutableOnPath(
  name,
  { env = process.env, platform = process.platform, fsImpl = fs } = {}
) {
  if (typeof name !== 'string' || !name) return null;
  const isWindows = platform === 'win32';
  const nodePath = isWindows ? path.win32 : path.posix;
  const pathValue = getPathEnv(env, isWindows);
  if (!pathValue) return null;
  const sep = isWindows ? ';' : ':';
  const names = isWindows
    ? [`${name}.exe`, `${name}.cmd`, `${name}.bat`, `${name}.com`, name]
    : [name];
  for (const rawDir of pathValue.split(sep)) {
    const dir = rawDir.trim().replace(/^"(.*)"$/, '$1');
    if (!dir) continue;
    for (const candidateName of names) {
      const candidate = nodePath.join(dir, candidateName);
      if (isFileSync(candidate, fsImpl)) return candidate;
    }
  }
  return null;
}

/**
 * Resolve the Python interpreter: explicit setting first, then project venvs,
 * then PATH. A custom path is preserved even when missing so the UI can show
 * a precise error instead of silently switching interpreters.
 */
function resolvePython({
  projectRoot,
  customPath = null,
  env = process.env,
  platform = process.platform,
  fsImpl = fs,
}) {
  const isWindows = platform === 'win32';
  const nodePath = isWindows ? path.win32 : path.posix;
  const sep = isWindows ? ';' : ':';

  if (typeof customPath === 'string' && customPath.trim() !== '') {
    const resolved = nodePath.resolve(customPath.trim());
    return { path: resolved, source: 'custom', found: isFileSync(resolved, fsImpl) };
  }

  const venvCandidates = [
    nodePath.join(projectRoot, '.venv', isWindows ? 'Scripts' : 'bin', isWindows ? 'python.exe' : 'python'),
    nodePath.join(projectRoot, 'venv', isWindows ? 'Scripts' : 'bin', isWindows ? 'python.exe' : 'python'),
  ];
  for (const candidate of venvCandidates) {
    if (isFileSync(candidate, fsImpl)) {
      return { path: candidate, source: 'auto', found: true };
    }
  }

  const pathValue = getPathEnv(env, isWindows);
  if (pathValue) {
    const executableNames = isWindows ? ['python.exe', 'python3.exe'] : ['python3', 'python'];
    for (const rawDir of pathValue.split(sep)) {
      const dir = rawDir.trim().replace(/^"(.*)"$/, '$1');
      if (!dir) continue;
      // The Microsoft Store python.exe stub lives under WindowsApps; running
      // it opens the Store instead of an interpreter, so never resolve it.
      if (isWindows && /\\WindowsApps(?:\\|$)/i.test(dir)) continue;
      for (const name of executableNames) {
        const candidate = nodePath.join(dir, name);
        if (isFileSync(candidate, fsImpl)) {
          return { path: candidate, source: 'auto', found: true };
        }
      }
    }
  }

  return { path: null, source: 'missing', found: false };
}

function buildTaskEnvironment(env = process.env) {
  // A stray PYTHONPATH could shadow the repo-local whisperx package, and a
  // bogus PYTHONHOME can break the interpreter outright; drop both.
  const taskEnv = { ...env };
  delete taskEnv.PYTHONPATH;
  delete taskEnv.PYTHONHOME;
  taskEnv.PYTHONUNBUFFERED = '1';
  taskEnv.PYTHONIOENCODING = 'utf-8';
  taskEnv.PYTHONUTF8 = '1';
  // Windows lacks symlink support unless Developer Mode is on; huggingface_hub
  // warns about it on every model download. Caching still works via copies.
  taskEnv.HF_HUB_DISABLE_SYMLINKS_WARNING = '1';

  // Known-benign import/runtime warnings that would otherwise clutter the run
  // log on every task. Keep this list tight so real warnings still surface:
  // - pkg_resources deprecation raised by ctranslate2's import of pkg_resources
  // - torchcodec DLL load failure from pyannote (message starts with a newline
  //   so it can only be filtered by module; whisperx always passes waveform
  //   dicts to pyannote, never files, so torchcodec is never actually used)
  // - TF32 reproducibility notice from pyannote when running on CUDA
  // - transformers deprecation for gradient_checkpointing in loaded configs
  const silencedWarnings = [
    'ignore:pkg_resources is deprecated:UserWarning',
    'ignore::UserWarning:pyannote.audio.core.io',
    'ignore:TensorFloat-32::pyannote.audio.utils.reproducibility',
    'ignore:Passing `gradient_checkpointing`:UserWarning:transformers.configuration_utils',
  ].join(',');
  taskEnv.PYTHONWARNINGS = taskEnv.PYTHONWARNINGS
    ? `${taskEnv.PYTHONWARNINGS},${silencedWarnings}`
    : silencedWarnings;
  return taskEnv;
}

const activeCommands = new Set();

function terminateActiveCommands() {
  for (const child of activeCommands) {
    try {
      if (child && typeof child.kill === 'function') child.kill();
    } catch {
      // The process may already have exited.
    }
  }
  activeCommands.clear();
}

function runCommand(command, args, { cwd, env, timeoutMs } = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    try {
      const child = execFile(
        command,
        args,
        {
          cwd,
          env,
          timeout: timeoutMs,
          maxBuffer: 4 * 1024 * 1024,
          windowsHide: true,
          encoding: 'utf8',
          shell: false,
        },
        (error, stdout, stderr) => {
          activeCommands.delete(child);
          finish({
            stdout: typeof stdout === 'string' ? stdout : String(stdout || ''),
            stderr: typeof stderr === 'string' ? stderr : String(stderr || ''),
            code: error ? (typeof error.code === 'number' ? error.code : null) : 0,
            errorCode: error && typeof error.code === 'string' ? error.code : null,
            timedOut: Boolean(error && error.killed),
            message: error ? error.message : null,
          });
        }
      );
      activeCommands.add(child);
    } catch (error) {
      finish({
        stdout: '',
        stderr: '',
        code: null,
        errorCode: typeof error.code === 'string' ? error.code : null,
        timedOut: false,
        message: error.message,
      });
    }
  });
}

function shortDetail(text, maxLength = 280) {
  if (typeof text !== 'string') return '';
  const trimmed = text.trim();
  if (trimmed.length <= maxLength) return trimmed;
  return `${trimmed.slice(0, maxLength - 1)}…`;
}

function lastNonEmptyLine(text) {
  if (typeof text !== 'string') return '';
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  return lines.length > 0 ? lines[lines.length - 1] : '';
}

function parseProbe(stdout) {
  if (typeof stdout !== 'string') return null;
  const lines = stdout.split(/\r?\n/);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index].trim();
    if (!line.startsWith(PROBE_MARKER)) continue;
    try {
      const parsed = JSON.parse(line.slice(PROBE_MARKER.length));
      if (parsed && typeof parsed === 'object') return parsed;
    } catch {
      return null;
    }
  }
  return null;
}

function pythonLaunchError(result, pythonPath, timeoutMs) {
  if (result.timedOut) {
    return `检查 Python 环境超时（超过 ${Math.round(timeoutMs / 1000)} 秒）。`;
  }
  if (result.errorCode === 'ENOENT') {
    return `找不到 Python 可执行文件：${pythonPath}`;
  }
  if (result.errorCode === 'EACCES' || result.errorCode === 'EPERM') {
    return `无法执行 Python（权限不足）：${pythonPath}`;
  }
  const detail = shortDetail(lastNonEmptyLine(result.stderr) || lastNonEmptyLine(result.stdout) || result.message);
  return detail ? `Python 环境检查失败：${detail}` : 'Python 环境检查失败。';
}

function parseFfmpegVersion(stdout) {
  if (typeof stdout !== 'string') return null;
  const match = /ffmpeg version\s+([^\s]+)/i.exec(stdout);
  return match ? match[1] : null;
}

async function checkFfmpeg({
  projectRoot,
  env,
  runner,
  timeoutMs,
  platform = process.platform,
  fsImpl = fs,
}) {
  const pathHit = resolveExecutableOnPath('ffmpeg', { env, platform, fsImpl });
  const result = await runner('ffmpeg', ['-version'], {
    cwd: projectRoot,
    env,
    timeoutMs,
  });

  if (result.errorCode === 'ENOENT') {
    return {
      ok: false,
      version: null,
      path: pathHit,
      error: '未找到 ffmpeg，请安装并确保它在 PATH 中。',
    };
  }
  if (result.timedOut) {
    return { ok: false, version: null, path: pathHit, error: '检查 ffmpeg 超时。' };
  }
  if (result.errorCode || result.code !== 0) {
    const detail = shortDetail(lastNonEmptyLine(result.stderr) || lastNonEmptyLine(result.stdout) || result.message);
    return {
      ok: false,
      version: null,
      path: pathHit,
      error: detail ? `ffmpeg 不可用：${detail}` : 'ffmpeg 不可用。',
    };
  }

  return {
    ok: true,
    version: parseFfmpegVersion(result.stdout),
    path: pathHit,
    error: null,
  };
}

async function checkPython({ pythonPath, projectRoot, env, runner, timeoutMs }) {
  if (!pythonPath) {
    return {
      pythonOk: false,
      whisperxOk: false,
      version: null,
      whisperxVersion: null,
      executable: null,
      cuda: null,
      hfTokenSet: null,
      pythonError: '未找到 Python 解释器。请安装 Python 或在设置中指定可执行文件。',
      whisperxError: 'Python 不可用，无法导入 WhisperX。',
    };
  }

  const result = await runner(pythonPath, ['-u', '-c', PYTHON_PROBE_SCRIPT], {
    cwd: projectRoot,
    env: buildTaskEnvironment(env),
    timeoutMs,
  });

  const info = result.code === 0 && !result.errorCode && !result.timedOut ? parseProbe(result.stdout) : null;

  if (!info) {
    const pythonError = pythonLaunchError(result, pythonPath, timeoutMs);
    return {
      pythonOk: false,
      whisperxOk: false,
      version: null,
      whisperxVersion: null,
      executable: null,
      cuda: null,
      hfTokenSet: null,
      pythonError,
      whisperxError: 'Python 不可用，无法导入 WhisperX。',
    };
  }

  const version = typeof info.python === 'string' ? info.python : null;
  const executable = typeof info.executable === 'string' ? info.executable : null;
  const cuda = info.cuda && typeof info.cuda === 'object' ? { ...info.cuda } : null;
  const hfTokenSet = typeof info.hf_token_set === 'boolean' ? info.hf_token_set : null;
  if (info.ok === true) {
    return {
      pythonOk: true,
      whisperxOk: true,
      version,
      whisperxVersion: typeof info.whisperx_version === 'string' ? info.whisperx_version : null,
      executable,
      cuda,
      hfTokenSet,
      pythonError: null,
      whisperxError: null,
    };
  }

  const detail = typeof info.error === 'string' ? shortDetail(info.error) : '未知导入错误';
  return {
    pythonOk: true,
    whisperxOk: false,
    version,
    whisperxVersion: null,
    executable,
    cuda,
    hfTokenSet,
    pythonError: null,
    whisperxError: `无法导入 WhisperX CLI：${detail}。请确认该 Python 环境已安装 WhisperX 及其依赖。`,
  };
}

/**
 * Run the non-invasive environment probes. Checks the interpreter, the
 * WhisperX CLI import, and ffmpeg availability without loading any model.
 */
async function checkEnvironment({
  pythonPath,
  projectRoot,
  env = process.env,
  runner = runCommand,
  pythonTimeoutMs = 90000,
  ffmpegTimeoutMs = 5000,
  platform = process.platform,
  fsImpl = fs,
}) {
  const [pythonResult, ffmpegResult] = await Promise.all([
    checkPython({
      pythonPath,
      projectRoot,
      env,
      runner,
      timeoutMs: pythonTimeoutMs,
    }).catch((error) => ({
      pythonOk: false,
      whisperxOk: false,
      version: null,
      whisperxVersion: null,
      executable: null,
      cuda: null,
      hfTokenSet: null,
      pythonError: `Python 环境检查失败：${shortDetail(error && error.message)}`,
      whisperxError: 'Python 不可用，无法导入 WhisperX。',
    })),
    checkFfmpeg({
      projectRoot,
      env,
      runner,
      timeoutMs: ffmpegTimeoutMs,
      platform,
      fsImpl,
    }).catch((error) => ({
      ok: false,
      version: null,
      path: null,
      error: `检查 ffmpeg 失败：${shortDetail(error && error.message)}`,
    })),
  ]);

  const python = {
    ok: pythonResult.pythonOk,
    version: pythonResult.version,
    error: pythonResult.pythonError,
  };
  const whisperx = {
    ok: pythonResult.whisperxOk,
    version: pythonResult.whisperxVersion,
    error: pythonResult.whisperxError,
  };
  const ffmpeg = {
    ok: ffmpegResult.ok,
    version: ffmpegResult.version,
    path: ffmpegResult.path || null,
    error: ffmpegResult.error,
  };
  const ok = python.ok && whisperx.ok && ffmpeg.ok;

  const problems = [];
  if (!python.ok && python.error) problems.push(python.error);
  if (!whisperx.ok && whisperx.error && whisperx.error !== 'Python 不可用，无法导入 WhisperX。') {
    problems.push(whisperx.error);
  }
  if (!ffmpeg.ok && ffmpeg.error) problems.push(ffmpeg.error);

  return {
    ok,
    pythonPath: pythonPath || null,
    checkedAt: new Date().toISOString(),
    python,
    whisperx,
    ffmpeg,
    message: ok ? '本地环境已就绪。' : problems.join(' '),
  };
}

// ---------------------------------------------------------------------------
// One-click diagnostics (read-only, never loads models or downloads weights)

function formatBytesHuman(bytes) {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '未知';
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  const digits = unitIndex === 0 ? 0 : value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(digits)} ${units[unitIndex]}`;
}

function diagnosticItem(id, label, status, detail, hint = null) {
  return {
    id,
    label,
    status,
    detail: typeof detail === 'string' ? detail : '',
    hint: typeof hint === 'string' && hint ? hint : null,
  };
}

async function readStatfs(targetPath, { fsImpl = fs, statfsImpl = null, statfs = null } = {}) {
  const impl = statfsImpl || statfs || null;
  if (!impl) {
    if (fsImpl && typeof fsImpl.statfsSync === 'function') {
      return fsImpl.statfsSync(targetPath);
    }
    if (fsImpl && typeof fsImpl.statfs === 'function') {
      return await new Promise((resolve, reject) => {
        fsImpl.statfs(targetPath, (error, stats) => {
          if (error) reject(error);
          else resolve(stats);
        });
      });
    }
    if (typeof fs.statfsSync === 'function') {
      return fs.statfsSync(targetPath);
    }
    if (typeof fs.statfs === 'function') {
      return await new Promise((resolve, reject) => {
        fs.statfs(targetPath, (error, stats) => {
          if (error) reject(error);
          else resolve(stats);
        });
      });
    }
    const unsupported = new Error('fs.statfs 不可用');
    unsupported.code = 'ENOSYS';
    throw unsupported;
  }

  if (impl.length >= 2) {
    return await new Promise((resolve, reject) => {
      const callback = (error, stats) => {
        if (error) reject(error);
        else resolve(stats);
      };
      try {
        if (impl.length >= 3) impl(targetPath, {}, callback);
        else impl(targetPath, callback);
      } catch (error) {
        reject(error);
      }
    });
  }

  const result = impl(targetPath);
  if (result && typeof result.then === 'function') return await result;
  return result;
}

async function checkOutputDirectorySpace({
  outputDir,
  fsImpl = fs,
  statfsImpl = null,
  statfs = null,
}) {
  const directoryHint = '请在主界面选择一个存在且可写的输出目录，或检查该目录的访问权限。';
  if (typeof outputDir !== 'string' || outputDir.trim() === '') {
    return {
      status: 'fail',
      detail: '尚未选择输出目录。',
      hint: '请先选择音频文件或手动指定输出目录后再运行诊断。',
    };
  }

  let stats;
  try {
    stats = fsImpl.statSync(outputDir);
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      return {
        status: 'fail',
        detail: `输出目录不存在：${outputDir}`,
        hint: directoryHint,
      };
    }
    if (error && (error.code === 'EACCES' || error.code === 'EPERM')) {
      return {
        status: 'fail',
        detail: `没有权限访问输出目录：${outputDir}`,
        hint: directoryHint,
      };
    }
    return {
      status: 'fail',
      detail: `无法访问输出目录：${outputDir}`,
      hint: directoryHint,
    };
  }
  if (!stats || typeof stats.isDirectory !== 'function' || !stats.isDirectory()) {
    return {
      status: 'fail',
      detail: `输出路径不是文件夹：${outputDir}`,
      hint: directoryHint,
    };
  }

  if (typeof fsImpl.openSync === 'function') {
    const probePath = path.join(
      outputDir,
      `.whisperx-diagnostic-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    );
    let handle = null;
    try {
      handle = fsImpl.openSync(probePath, 'wx');
    } catch {
      return {
        status: 'fail',
        detail: `输出目录不可写：${outputDir}`,
        hint: directoryHint,
      };
    }
    try {
      if (handle !== null && handle !== undefined && typeof fsImpl.closeSync === 'function') {
        fsImpl.closeSync(handle);
      }
    } catch {
      // Deletion below is still attempted.
    }
    try {
      if (typeof fsImpl.unlinkSync === 'function') fsImpl.unlinkSync(probePath);
    } catch {
      // A stale probe file is harmless; the directory itself was writable.
    }
  }

  let fsStats;
  try {
    fsStats = await readStatfs(outputDir, { fsImpl, statfsImpl, statfs });
  } catch (error) {
    const detail = shortDetail(error && error.message ? error.message : String(error || ''));
    return {
      status: 'skip',
      detail: detail
        ? `无法读取输出目录剩余空间（${detail}）。`
        : '无法读取输出目录剩余空间。',
      hint: null,
    };
  }

  const blockSize = Number(
    fsStats && (fsStats.bsize !== undefined ? fsStats.bsize : fsStats.frsize)
  );
  const availableBlocks = Number(
    fsStats && (fsStats.bavail !== undefined ? fsStats.bavail : fsStats.bfree)
  );
  if (
    !Number.isFinite(blockSize) ||
    !Number.isFinite(availableBlocks) ||
    blockSize <= 0 ||
    availableBlocks < 0
  ) {
    return {
      status: 'skip',
      detail: '无法解析输出目录的磁盘剩余空间。',
      hint: null,
    };
  }

  const freeBytes = blockSize * availableBlocks;
  return {
    status: 'ok',
    detail: `输出目录可写，剩余空间 ${formatBytesHuman(freeBytes)}（${outputDir}）`,
    hint: null,
    freeBytes,
  };
}

function normalizeSharedGpuStatus(value) {
  if (!value || typeof value !== 'object') return null;
  if (typeof value.available !== 'boolean') return null;
  return {
    available: value.available,
    detail:
      typeof value.detail === 'string' && value.detail.trim() ? value.detail : null,
  };
}

async function checkNvidiaSmi({
  projectRoot,
  env,
  runner,
  timeoutMs,
  probeNvidiaSmi = null,
}) {
  let shared = probeNvidiaSmi;
  if (typeof shared === 'function') {
    try {
      shared = await shared();
    } catch {
      shared = null;
    }
  } else if (shared && typeof shared.then === 'function') {
    try {
      shared = await shared;
    } catch {
      shared = null;
    }
  }
  const normalizedShared = normalizeSharedGpuStatus(shared);
  if (normalizedShared) return normalizedShared;

  const result = await runner('nvidia-smi', GPU_QUERY_ARGS, {
    cwd: projectRoot,
    env,
    timeoutMs,
  });

  if (result.errorCode === 'ENOENT') {
    return {
      available: false,
      detail: '未找到 nvidia-smi（可能未安装 NVIDIA 驱动，或为非 NVIDIA 显卡）。',
    };
  }
  if (result.timedOut) {
    return {
      available: false,
      detail: `nvidia-smi 调用超时（超过 ${formatTimeoutSeconds(timeoutMs)} 秒）。`,
    };
  }
  if (result.errorCode || result.code !== 0) {
    const detail = shortDetail(
      lastNonEmptyLine(result.stderr) || lastNonEmptyLine(result.stdout) || result.message
    );
    return {
      available: false,
      detail: detail ? `nvidia-smi 不可用：${detail}` : 'nvidia-smi 不可用。',
    };
  }
  const parsed = parseNvidiaSmiOutput(result.stdout);
  if (!parsed) {
    return { available: false, detail: 'nvidia-smi 输出无法解析。' };
  }
  return { available: true, detail: null };
}

function buildCudaDiagnostic(pythonResult) {
  if (!pythonResult || !pythonResult.pythonOk) {
    return diagnosticItem(
      'cuda',
      'GPU / CUDA',
      'fail',
      'Python 不可用，无法检查 CUDA。',
      '请先修复 Python 解释器，再重新运行诊断。'
    );
  }
  const cuda = pythonResult.cuda;
  if (!cuda || typeof cuda !== 'object') {
    const whisperxError =
      typeof pythonResult.whisperxError === 'string' ? pythonResult.whisperxError : '';
    if (/cudnn/i.test(whisperxError)) {
      return diagnosticItem(
        'cuda',
        'GPU / CUDA',
        'fail',
        `CUDA 不可用：${shortDetail(whisperxError)}`,
        '检测到 cuDNN 相关错误，请参考项目根目录的 CUDNN_TROUBLESHOOTING.md 排查驱动与 CUDA/cuDNN 版本。'
      );
    }
    return diagnosticItem(
      'cuda',
      'GPU / CUDA',
      'warn',
      '探针未返回 CUDA 信息。',
      '请重新检查本地环境；若问题持续，请确认 Python 环境中已安装 torch。'
    );
  }
  if (cuda.available === true) {
    return diagnosticItem(
      'cuda',
      'GPU / CUDA',
      'ok',
      cuda.device ? `CUDA 可用 · ${cuda.device}` : 'CUDA 可用。'
    );
  }

  const cudaError = typeof cuda.error === 'string' ? cuda.error : '';
  const whisperxError =
    typeof pythonResult.whisperxError === 'string' ? pythonResult.whisperxError : '';
  const cudnnRelated = /cudnn/i.test(cudaError) || /cudnn/i.test(whisperxError);
  const detail = cudaError
    ? `CUDA 不可用：${shortDetail(cudaError)}`
    : 'CUDA 不可用（未检测到可用的 NVIDIA GPU 或 CUDA 运行时）。';
  const hint = cudnnRelated
    ? '检测到 cuDNN 相关错误，请参考项目根目录的 CUDNN_TROUBLESHOOTING.md 排查驱动与 CUDA/cuDNN 版本。'
    : '请确认已安装支持 CUDA 的 PyTorch 与匹配的 NVIDIA 驱动；没有 NVIDIA GPU 时可在转写配置中选择 CPU。';
  return diagnosticItem('cuda', 'GPU / CUDA', 'fail', detail, hint);
}

async function runDiagnostics({
  pythonPath,
  projectRoot,
  outputDir = null,
  env = process.env,
  runner = runCommand,
  pythonTimeoutMs = 90000,
  ffmpegTimeoutMs = 5000,
  nvidiaSmiTimeoutMs = 5000,
  probeNvidiaSmi = null,
  statfsImpl = null,
  statfs = null,
  fsImpl = fs,
  platform = process.platform,
}) {
  const [pythonResult, ffmpegResult, nvidiaResult, outputResult] = await Promise.all([
    checkPython({
      pythonPath,
      projectRoot,
      env,
      runner,
      timeoutMs: pythonTimeoutMs,
    }).catch((error) => ({
      pythonOk: false,
      whisperxOk: false,
      version: null,
      whisperxVersion: null,
      executable: null,
      cuda: null,
      hfTokenSet: null,
      pythonError: `Python 环境检查失败：${shortDetail(error && error.message)}`,
      whisperxError: 'Python 不可用，无法导入 WhisperX。',
    })),
    checkFfmpeg({
      projectRoot,
      env,
      runner,
      timeoutMs: ffmpegTimeoutMs,
      platform,
      fsImpl,
    }).catch((error) => ({
      ok: false,
      version: null,
      path: null,
      error: `检查 ffmpeg 失败：${shortDetail(error && error.message)}`,
    })),
    checkNvidiaSmi({
      projectRoot,
      env,
      runner,
      timeoutMs: nvidiaSmiTimeoutMs,
      probeNvidiaSmi,
    }).catch((error) => ({
      available: false,
      detail: `检查 nvidia-smi 失败：${shortDetail(error && error.message)}`,
    })),
    checkOutputDirectorySpace({
      outputDir,
      fsImpl,
      statfsImpl,
      statfs,
    }).catch((error) => ({
      status: 'skip',
      detail: `无法检查输出目录：${shortDetail(error && error.message)}`,
      hint: null,
    })),
  ]);

  const items = [];

  const pythonOk = Boolean(pythonResult.pythonOk);
  items.push(
    diagnosticItem(
      'python',
      'Python 解释器',
      pythonOk ? 'ok' : 'fail',
      pythonOk
        ? pythonResult.version
          ? `Python ${pythonResult.version}`
          : 'Python 可运行。'
        : pythonResult.pythonError || 'Python 不可用。',
      pythonOk
        ? null
        : '请在“环境配置”中选择可用的 Python 解释器，或安装 Python 3.10+ 并加入 PATH。'
    )
  );

  const whisperxOk = pythonOk && Boolean(pythonResult.whisperxOk);
  items.push(
    diagnosticItem(
      'whisperx',
      'WhisperX CLI',
      whisperxOk ? 'ok' : 'fail',
      whisperxOk
        ? pythonResult.whisperxVersion
          ? `WhisperX ${pythonResult.whisperxVersion}`
          : 'WhisperX CLI 可导入。'
        : pythonResult.whisperxError || 'WhisperX 不可用。',
      whisperxOk
        ? null
        : '请确认所选 Python 环境已安装 WhisperX 及其依赖（例如在项目目录执行 pip install -e .）。'
    )
  );

  const ffmpegOk = Boolean(ffmpegResult.ok);
  const ffmpegVersion = ffmpegResult.version || null;
  const ffmpegPath = ffmpegResult.path || null;
  let ffmpegDetail = 'ffmpeg 可执行。';
  if (ffmpegOk) {
    if (ffmpegVersion && ffmpegPath) {
      ffmpegDetail = `ffmpeg ${ffmpegVersion}（${ffmpegPath}）`;
    } else if (ffmpegVersion) {
      ffmpegDetail = `ffmpeg ${ffmpegVersion}`;
    } else if (ffmpegPath) {
      ffmpegDetail = `ffmpeg 可执行（${ffmpegPath}）`;
    }
  } else {
    ffmpegDetail = ffmpegResult.error || 'ffmpeg 不可用。';
  }
  items.push(
    diagnosticItem(
      'ffmpeg',
      'ffmpeg',
      ffmpegOk ? 'ok' : 'fail',
      ffmpegDetail,
      ffmpegOk
        ? null
        : '请安装 ffmpeg 并将其加入 PATH（Windows 可将 ffmpeg.exe 所在目录加入系统 PATH，Linux/macOS 可通过包管理器安装）。'
    )
  );

  items.push(buildCudaDiagnostic(pythonResult));

  const nvidiaAvailable = Boolean(nvidiaResult && nvidiaResult.available);
  items.push(
    diagnosticItem(
      'nvidia-smi',
      'nvidia-smi',
      nvidiaAvailable ? 'ok' : 'warn',
      nvidiaAvailable
        ? 'nvidia-smi 可用，可用于监控 GPU 利用率与显存。'
        : (nvidiaResult && nvidiaResult.detail) || 'nvidia-smi 不可用。',
      nvidiaAvailable
        ? null
        : '若使用 NVIDIA GPU，请安装或更新显卡驱动并确认 nvidia-smi 在 PATH 中；非 NVIDIA 显卡可忽略此项。'
    )
  );

  items.push(
    diagnosticItem(
      'output-dir',
      '输出目录',
      outputResult.status || 'skip',
      outputResult.detail || '',
      outputResult.hint || null
    )
  );

  const hfTokenSet =
    typeof pythonResult.hfTokenSet === 'boolean'
      ? pythonResult.hfTokenSet
      : Boolean(
          env &&
            typeof env.HF_TOKEN === 'string' &&
            env.HF_TOKEN.trim() !== ''
        );
  items.push(
    diagnosticItem(
      'hf-token',
      'HF_TOKEN',
      hfTokenSet ? 'ok' : 'warn',
      hfTokenSet
        ? 'HF_TOKEN 已设置（仅检查是否存在，不显示值）。'
        : 'HF_TOKEN 未设置（仅说话人分离需要）。',
      hfTokenSet
        ? null
        : '如需说话人分离，请先在 Hugging Face 接受 pyannote 模型协议，再设置 HF_TOKEN 环境变量并重启应用。'
    )
  );

  const failCount = items.filter((item) => item.status === 'fail').length;
  return {
    ok: failCount === 0,
    checkedAt: new Date().toISOString(),
    pythonPath: pythonPath || null,
    outputDir: outputDir || null,
    items,
  };
}

module.exports = {
  PROBE_MARKER,
  PYTHON_PROBE_SCRIPT,
  resolvePython,
  resolveExecutableOnPath,
  buildTaskEnvironment,
  runCommand,
  terminateActiveCommands,
  checkEnvironment,
  checkPython,
  checkFfmpeg,
  checkNvidiaSmi,
  checkOutputDirectorySpace,
  runDiagnostics,
  parseProbe,
  parseFfmpegVersion,
};
