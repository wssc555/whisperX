'use strict';

const { spawn } = require('node:child_process');

function safeChildKill(child, signal) {
  if (!child || typeof child.kill !== 'function') return;
  try {
    child.kill(signal);
  } catch {
    // Process may already have exited.
  }
}

function runTaskkill(pid, spawnImpl, onFailure) {
  try {
    const killer = spawnImpl(
      'taskkill',
      ['/PID', String(pid), '/T', '/F'],
      { windowsHide: true, stdio: 'ignore', shell: false }
    );
    if (killer && typeof killer.on === 'function') {
      killer.on('error', onFailure);
      killer.on('exit', (code) => {
        if (code !== 0) onFailure();
      });
    }
  } catch {
    onFailure();
  }
}

/**
 * Terminate the CLI and its descendants. On Windows taskkill /T /F walks the
 * process tree (including ffmpeg). On POSIX the CLI is spawned as a process
 * group leader, so signaling -pid reaches both Python and ffmpeg.
 */
function killProcessTree(pid, child, { platform = process.platform, spawnImpl = spawn } = {}) {
  if (!Number.isInteger(pid) || pid <= 0) return;

  if (platform === 'win32') {
    runTaskkill(pid, spawnImpl, () => safeChildKill(child));
    return;
  }

  try {
    process.kill(-pid, 'SIGTERM');
  } catch {
    safeChildKill(child, 'SIGTERM');
  }
}

function forceKillProcessTree(pid, child, { platform = process.platform, spawnImpl = spawn } = {}) {
  if (!Number.isInteger(pid) || pid <= 0) return;

  if (platform === 'win32') {
    runTaskkill(pid, spawnImpl, () => safeChildKill(child));
    return;
  }

  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    safeChildKill(child, 'SIGKILL');
  }
}

module.exports = { killProcessTree, forceKillProcessTree };
