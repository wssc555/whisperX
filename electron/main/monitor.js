'use strict';

const os = require('node:os');
const { execFile } = require('node:child_process');
const { LIMITS } = require('./catalog');

const GPU_QUERY_ARGS = Object.freeze([
  '--query-gpu=utilization.gpu,memory.used,memory.total',
  '--format=csv,noheader,nounits',
]);

function clampPercent(value) {
  if (!Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, value));
}

function finiteNonNegative(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function truncateDetail(text, maxLength = 200) {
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

function parseNvidiaSmiOutput(stdout) {
  if (typeof stdout !== 'string') return null;
  const lines = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  for (const line of lines) {
    const parts = line.split(',').map((part) => part.trim());
    if (parts.length < 3) continue;
    // Number('') is 0; reject empty/placeholder fields instead of reporting
    // bogus zero GPU metrics.
    const tokens = parts.slice(0, 3);
    if (tokens.some((token) => !/^\d+(?:\.\d+)?$/.test(token))) continue;
    const utilPercent = Number(tokens[0]);
    const memUsedMiB = Number(tokens[1]);
    const memTotalMiB = Number(tokens[2]);
    if (!finiteNonNegative(utilPercent) || utilPercent > 100) continue;
    if (!finiteNonNegative(memUsedMiB) || !finiteNonNegative(memTotalMiB)) continue;
    return { utilPercent, memUsedMiB, memTotalMiB };
  }
  return null;
}

function normalizeRunnerResult(raw) {
  if (typeof raw === 'string') {
    return {
      stdout: raw,
      stderr: '',
      code: 0,
      errorCode: null,
      timedOut: false,
      message: null,
    };
  }
  if (raw && typeof raw === 'object') {
    const error = raw.error && typeof raw.error === 'object' ? raw.error : null;
    return {
      stdout: typeof raw.stdout === 'string' ? raw.stdout : String(raw.stdout || ''),
      stderr: typeof raw.stderr === 'string' ? raw.stderr : String(raw.stderr || ''),
      code:
        typeof raw.code === 'number'
          ? raw.code
          : raw.error
            ? null
            : 0,
      errorCode:
        typeof raw.errorCode === 'string'
          ? raw.errorCode
          : error && typeof error.code === 'string'
            ? error.code
            : null,
      timedOut: Boolean(raw.timedOut || (error && error.killed)),
      message:
        typeof raw.message === 'string'
          ? raw.message
          : error && typeof error.message === 'string'
            ? error.message
            : null,
    };
  }
  return {
    stdout: '',
    stderr: '',
    code: null,
    errorCode: null,
    timedOut: false,
    message: 'nvidia-smi 未返回结果',
  };
}

function formatTimeoutSeconds(timeoutMs) {
  const ms =
    typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0
      ? timeoutMs
      : 0;
  const seconds = ms / 1000;
  if (Number.isInteger(seconds)) return String(seconds);
  return seconds.toFixed(1);
}

function describeGpuFailure(result, timeoutMs) {
  if (result.errorCode === 'ENOENT') {
    return '未找到 nvidia-smi（可能未安装 NVIDIA 驱动，或为非 NVIDIA 显卡）';
  }
  if (result.errorCode === 'EACCES' || result.errorCode === 'EPERM') {
    return '无法执行 nvidia-smi（权限不足）';
  }
  if (result.timedOut) {
    return `nvidia-smi 调用超时（超过 ${formatTimeoutSeconds(timeoutMs)} 秒）`;
  }
  if (result.errorCode) {
    return `无法运行 nvidia-smi（${result.errorCode}）`;
  }
  if (result.code !== 0) {
    const detail = truncateDetail(
      lastNonEmptyLine(result.stderr) || lastNonEmptyLine(result.stdout) || result.message || ''
    );
    return detail ? `nvidia-smi 不可用：${detail}` : 'nvidia-smi 不可用';
  }
  return 'nvidia-smi 输出无法解析';
}

function resolveBroadcast(broadcast) {
  if (typeof broadcast === 'function') return broadcast;
  if (broadcast && typeof broadcast.monitor === 'function') {
    return (payload) => broadcast.monitor(payload);
  }
  return () => {};
}

function positiveNumber(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
}

/**
 * Samples system CPU/memory plus NVIDIA GPU utilization/VRAM via nvidia-smi.
 * Runs entirely inside the Electron main process; no renderer privileges and
 * no separate daemon are involved.
 */
class MonitorService {
  constructor(options = {}) {
    this.os = options.os || options.osImpl || os;
    this.now = typeof options.now === 'function' ? options.now : () => Date.now();
    this.setIntervalFn =
      typeof options.setInterval === 'function' ? options.setInterval : setInterval;
    this.clearIntervalFn =
      typeof options.clearInterval === 'function' ? options.clearInterval : clearInterval;
    this.sampleIntervalMs = positiveNumber(
      options.sampleIntervalMs,
      LIMITS.monitorSampleIntervalMs
    );
    this.gpuRetryMs = positiveNumber(options.gpuRetryMs, LIMITS.monitorGpuRetryMs);
    this.gpuTimeoutMs = positiveNumber(options.gpuTimeoutMs, LIMITS.monitorGpuTimeoutMs);
    this.broadcast = resolveBroadcast(options.broadcast);
    this.runner =
      options.runner || options.gpuRunner || options.execFileRunner || null;
    this.execFileImpl =
      typeof options.execFile === 'function' ? options.execFile : execFile;
    this.cwd = options.cwd || process.cwd();
    this.env = options.env || process.env;
    this.shouldSample =
      typeof options.shouldSample === 'function' ? options.shouldSample : null;

    this.enabled = false;
    this.paused = false;
    this._timer = null;
    this._lastCpu = null;

    this._gpuInFlight = false;
    this._gpuInFlightPromise = null;
    this._gpuAvailable = null;
    this._gpuDetail = null;
    this._gpuCheckedAt = 0;
    this._lastGpu = null;
    this._gpuGeneration = 0;
    this._activeGpuChild = null;

    if (options.enabled === true) {
      this.start();
    }
  }

  start() {
    if (this.enabled && this._timer) return;
    this.enabled = true;
    this.paused = false;
    this._primeCpu();
    if (!this._timer) {
      this._timer = this.setIntervalFn(() => this._tick(), this.sampleIntervalMs);
      if (this._timer && typeof this._timer.unref === 'function') {
        this._timer.unref();
      }
    }
    // Prime the first sample immediately so GPU probing happens at startup
    // and the UI gets memory/GPU data without waiting a full period.
    this.sampleOnce().catch(() => {});
  }

  stop() {
    this.enabled = false;
    this.paused = false;
    this._gpuGeneration += 1;
    this._gpuInFlight = false;
    this._gpuInFlightPromise = null;
    if (this._timer) {
      this.clearIntervalFn(this._timer);
      this._timer = null;
    }
    this._killActiveGpuChild();
    this._lastCpu = null;
  }

  pause() {
    this.paused = true;
  }

  resume() {
    this.paused = false;
    this._primeCpu();
    if (this.enabled && !this._timer) {
      this._timer = this.setIntervalFn(() => this._tick(), this.sampleIntervalMs);
      if (this._timer && typeof this._timer.unref === 'function') {
        this._timer.unref();
      }
    }
    if (this.enabled) this.sampleOnce().catch(() => {});
  }

  setEnabled(enabled) {
    const on = Boolean(enabled);
    if (on) {
      if (!this.enabled) this.start();
      else this.resume();
    } else {
      this.stop();
    }
  }

  /**
   * Returns total VRAM in MiB when an NVIDIA GPU is available, otherwise null.
   * Reuses the monitor's cached probe or runs one on demand (e.g. auto model
   * selection while the monitor is disabled).
   */
  async getGpuMemoryTotalMiB() {
    if (this._gpuAvailable === true && this._lastGpu) {
      return this._lastGpu.memTotalMiB;
    }
    try {
      await this.getGpuAvailability();
    } catch {
      return null;
    }
    if (this._gpuAvailable === true && this._lastGpu) {
      return this._lastGpu.memTotalMiB;
    }
    return null;
  }

  /**
   * Shares nvidia-smi availability with the diagnostics probe. Cached results
   * are reused; an unknown or stale failed probe triggers a fresh check.
   */
  async getGpuAvailability() {
    const now = this.now();
    if (this._gpuAvailable !== null) {
      const staleFailure =
        this._gpuAvailable === false && now - this._gpuCheckedAt >= this.gpuRetryMs;
      if (!staleFailure) {
        return {
          available: this._gpuAvailable,
          detail: this._gpuDetail || null,
          checkedAt: this._gpuCheckedAt || null,
        };
      }
    }

    if (this._gpuInFlightPromise) {
      const outcome = await this._gpuInFlightPromise.catch(() => null);
      if (outcome) {
        return {
          available: outcome.available,
          detail: outcome.detail || null,
          checkedAt: this._gpuCheckedAt || now,
        };
      }
    }

    const outcome = await this._probeGpu(now);
    return {
      available: outcome.available,
      detail: outcome.detail || null,
      checkedAt: this._gpuCheckedAt || now,
    };
  }

  async sampleOnce() {
    if (!this.enabled || this.paused) return null;
    if (this.shouldSample) {
      let allowed = true;
      try {
        allowed = Boolean(this.shouldSample());
      } catch {
        allowed = false;
      }
      if (!allowed) return null;
    }

    const now = this.now();
    const cpuPercent = this._sampleCpu();
    const memory = this._readMemory();

    let gpuPromise = null;
    if (this._shouldAttemptGpu(now)) {
      gpuPromise = this._probeGpu(now);
    }
    if (gpuPromise) {
      try {
        await gpuPromise;
      } catch {
        // Failure is reflected in _gpuAvailable/_gpuDetail.
      }
    }

    if (!this.enabled || this.paused) return null;

    const gpu =
      this._gpuAvailable === true && this._lastGpu
        ? {
            available: true,
            utilPercent: this._lastGpu.utilPercent,
            memUsedMiB: this._lastGpu.memUsedMiB,
            memTotalMiB: this._lastGpu.memTotalMiB,
          }
        : null;
    const payload = {
      cpuPercent,
      memUsedBytes: memory.memUsedBytes,
      memTotalBytes: memory.memTotalBytes,
      gpu,
    };
    try {
      this.broadcast(payload);
    } catch {
      // A renderer broadcast failure must never stop the sampler.
    }
    return payload;
  }

  _tick() {
    if (!this.enabled || this.paused) return;
    if (this.shouldSample) {
      let allowed = true;
      try {
        allowed = Boolean(this.shouldSample());
      } catch {
        allowed = false;
      }
      if (!allowed) {
        // The window is minimized/hidden: skip sampling entirely. resume()
        // re-baselines CPU so a long hidden period does not spike.
        return;
      }
    }
    this.sampleOnce().catch(() => {});
  }

  _readCpuSnapshot() {
    let cpus;
    try {
      cpus = this.os.cpus();
    } catch {
      return null;
    }
    if (!Array.isArray(cpus) || cpus.length === 0) return null;
    return cpus.map((cpu) => {
      const times = cpu && cpu.times && typeof cpu.times === 'object' ? cpu.times : {};
      const user = Number(times.user) || 0;
      const nice = Number(times.nice) || 0;
      const sys = Number(times.sys) || 0;
      const idle = Number(times.idle) || 0;
      const irq = Number(times.irq) || 0;
      const steal = Number(times.steal) || 0;
      return { idle, total: user + nice + sys + idle + irq + steal };
    });
  }

  _primeCpu() {
    this._lastCpu = this._readCpuSnapshot();
  }

  _sampleCpu() {
    const current = this._readCpuSnapshot();
    if (!current) return 0;
    const previous = this._lastCpu;
    this._lastCpu = current;
    if (!previous || previous.length === 0) return 0;

    const count = Math.min(previous.length, current.length);
    let idleDelta = 0;
    let totalDelta = 0;
    for (let index = 0; index < count; index += 1) {
      const before = previous[index];
      const after = current[index];
      idleDelta += after.idle - before.idle;
      totalDelta += after.total - before.total;
    }
    if (totalDelta <= 0) return 0;
    const busyDelta = totalDelta - idleDelta;
    return clampPercent((busyDelta / totalDelta) * 100);
  }

  _readMemory() {
    let total = 0;
    let free = 0;
    try {
      total = Number(this.os.totalmem());
      free = Number(this.os.freemem());
    } catch {
      total = 0;
      free = 0;
    }
    if (!finiteNonNegative(total) || !finiteNonNegative(free)) {
      return { memUsedBytes: 0, memTotalBytes: 0 };
    }
    return { memUsedBytes: Math.max(0, total - free), memTotalBytes: total };
  }

  _shouldAttemptGpu(now) {
    if (this._gpuInFlight) return false;
    if (this._gpuAvailable === true) return true;
    if (this._gpuAvailable === false) {
      return now - this._gpuCheckedAt >= this.gpuRetryMs;
    }
    return true;
  }

  _probeGpu(now = this.now()) {
    if (this._gpuInFlight && this._gpuInFlightPromise) {
      return this._gpuInFlightPromise;
    }
    const generation = this._gpuGeneration;
    this._gpuInFlight = true;
    const rawPromise = (async () => {
      let outcome;
      try {
        const raw = await this._invokeGpuRunner(this.gpuTimeoutMs);
        outcome = this._interpretGpuResult(raw);
      } catch (error) {
        if (error && error.code === 'ENOENT') {
          outcome = {
            available: false,
            detail: '未找到 nvidia-smi（可能未安装 NVIDIA 驱动，或为非 NVIDIA 显卡）',
          };
        } else if (error && (error.killed || error.code === 'ETIMEDOUT')) {
          outcome = {
            available: false,
            detail: `nvidia-smi 调用超时（超过 ${formatTimeoutSeconds(this.gpuTimeoutMs)} 秒）`,
          };
        } else {
          const detail = truncateDetail(
            error && error.message ? error.message : '未知错误'
          );
          outcome = {
            available: false,
            detail: detail ? `无法运行 nvidia-smi：${detail}` : '无法运行 nvidia-smi',
          };
        }
      }

      if (generation === this._gpuGeneration) {
        this._gpuAvailable = outcome.available;
        this._gpuDetail = outcome.detail || null;
        this._gpuCheckedAt = this.now();
        this._lastGpu = outcome.available
          ? {
              utilPercent: outcome.utilPercent,
              memUsedMiB: outcome.memUsedMiB,
              memTotalMiB: outcome.memTotalMiB,
            }
          : null;
      }
      return outcome;
    })();

    const trackedPromise = rawPromise.finally(() => {
      if (this._gpuInFlightPromise === trackedPromise) {
        this._gpuInFlight = false;
        this._gpuInFlightPromise = null;
      }
    });
    this._gpuInFlightPromise = trackedPromise;
    return trackedPromise;
  }

  async _invokeGpuRunner(timeoutMs) {
    if (typeof this.runner === 'function') {
      const options = {
        cwd: this.cwd,
        env: this.env,
        timeoutMs,
        windowsHide: true,
        shell: false,
      };
      if (this.runner.length >= 4) {
        return new Promise((resolve) => {
          let settled = false;
          const finish = (result) => {
            if (settled) return;
            settled = true;
            resolve(result);
          };
          try {
            this.runner('nvidia-smi', GPU_QUERY_ARGS, options, (error, stdout, stderr) => {
              finish({
                stdout: typeof stdout === 'string' ? stdout : String(stdout || ''),
                stderr: typeof stderr === 'string' ? stderr : String(stderr || ''),
                code: error ? (typeof error.code === 'number' ? error.code : null) : 0,
                errorCode: error && typeof error.code === 'string' ? error.code : null,
                timedOut: Boolean(error && error.killed),
                message: error ? error.message : null,
              });
            });
          } catch (error) {
            finish({
              stdout: '',
              stderr: '',
              code: null,
              errorCode: typeof error.code === 'string' ? error.code : null,
              timedOut: false,
              message: error && error.message ? error.message : '无法启动 nvidia-smi',
            });
          }
        });
      }
      return this.runner('nvidia-smi', GPU_QUERY_ARGS, options);
    }
    return this._runDefaultGpuCommand(timeoutMs);
  }

  _runDefaultGpuCommand(timeoutMs) {
    return new Promise((resolve) => {
      let settled = false;
      let child = null;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        resolve(result);
      };
      try {
        child = this.execFileImpl(
          'nvidia-smi',
          GPU_QUERY_ARGS,
          {
            cwd: this.cwd,
            env: this.env,
            timeout: timeoutMs,
            maxBuffer: 1024 * 1024,
            windowsHide: true,
            encoding: 'utf8',
            shell: false,
          },
          (error, stdout, stderr) => {
            if (this._activeGpuChild && this._activeGpuChild === child) {
              this._activeGpuChild = null;
            }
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
        this._activeGpuChild = child || null;
        if (child && typeof child.on === 'function') {
          // execFile reports failures through the callback; this listener only
          // prevents an unhandled 'error' event in unusual environments.
          child.on('error', () => {});
        }
      } catch (error) {
        finish({
          stdout: '',
          stderr: '',
          code: null,
          errorCode: typeof error.code === 'string' ? error.code : null,
          timedOut: false,
          message: error && error.message ? error.message : '无法启动 nvidia-smi',
        });
      }
    });
  }

  _interpretGpuResult(raw) {
    if (raw && typeof raw === 'object' && raw.available === true) {
      const utilPercent = Number(raw.utilPercent);
      const memUsedMiB = Number(raw.memUsedMiB);
      const memTotalMiB = Number(raw.memTotalMiB);
      if (
        finiteNonNegative(utilPercent) &&
        utilPercent <= 100 &&
        finiteNonNegative(memUsedMiB) &&
        finiteNonNegative(memTotalMiB)
      ) {
        return {
          available: true,
          utilPercent,
          memUsedMiB,
          memTotalMiB,
          detail: null,
        };
      }
      return { available: false, detail: 'nvidia-smi 输出无法解析' };
    }
    if (raw && typeof raw === 'object' && raw.available === false) {
      const detail =
        typeof raw.detail === 'string' && raw.detail.trim()
          ? truncateDetail(raw.detail)
          : 'nvidia-smi 不可用';
      return { available: false, detail };
    }

    const result = normalizeRunnerResult(raw);
    if (result.errorCode || result.timedOut || result.code !== 0) {
      return {
        available: false,
        detail: describeGpuFailure(result, this.gpuTimeoutMs),
      };
    }
    const parsed = parseNvidiaSmiOutput(result.stdout);
    if (!parsed) {
      return { available: false, detail: 'nvidia-smi 输出无法解析' };
    }
    return { available: true, ...parsed, detail: null };
  }

  _killActiveGpuChild() {
    const child = this._activeGpuChild;
    this._activeGpuChild = null;
    if (!child || typeof child.kill !== 'function') return;
    try {
      child.kill();
    } catch {
      // The process may already have exited.
    }
  }
}

module.exports = {
  MonitorService,
  GPU_QUERY_ARGS,
  parseNvidiaSmiOutput,
  formatTimeoutSeconds,
};
