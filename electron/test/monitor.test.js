'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  MonitorService,
  GPU_QUERY_ARGS,
  parseNvidiaSmiOutput,
} = require('../main/monitor');

function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

function makeFakeTimers() {
  let nextId = 1;
  const intervals = new Map();
  return {
    setInterval(fn, ms) {
      const id = nextId;
      nextId += 1;
      intervals.set(id, { fn, ms });
      return id;
    },
    clearInterval(id) {
      intervals.delete(id);
    },
    tick() {
      for (const entry of Array.from(intervals.values())) entry.fn();
    },
    get count() {
      return intervals.size;
    },
  };
}

function cpuSnapshot(busy) {
  // Two cores: previous totals 1000 each, idle 850 / 900.
  if (!busy) {
    return [
      { times: { user: 100, nice: 0, sys: 50, idle: 850, irq: 0 } },
      { times: { user: 50, nice: 0, sys: 50, idle: 900, irq: 0 } },
    ];
  }
  // Busy snapshot: deltas total 1000+1000, idle +800+900 -> 300/2000 = 15%.
  return [
    { times: { user: 250, nice: 0, sys: 100, idle: 1650, irq: 0 } },
    { times: { user: 150, nice: 0, sys: 50, idle: 1800, irq: 0 } },
  ];
}

function makeFakeOs(sequence) {
  let index = 0;
  return {
    cpus() {
      const snapshot = sequence[Math.min(index, sequence.length - 1)];
      index += 1;
      return snapshot;
    },
    totalmem() {
      return 16 * 1024 * 1024 * 1024;
    },
    freemem() {
      return 8 * 1024 * 1024 * 1024;
    },
  };
}

function gpuOk(stdout = '35, 2048, 8192\n') {
  return {
    stdout,
    stderr: '',
    code: 0,
    errorCode: null,
    timedOut: false,
    message: null,
  };
}

function gpuMissing() {
  return {
    stdout: '',
    stderr: '',
    code: null,
    errorCode: 'ENOENT',
    timedOut: false,
    message: 'spawn nvidia-smi ENOENT',
  };
}

test('parseNvidiaSmiOutput reads the first valid GPU line and rejects garbage', () => {
  assert.deepEqual(parseNvidiaSmiOutput('35, 2048, 8192\n'), {
    utilPercent: 35,
    memUsedMiB: 2048,
    memTotalMiB: 8192,
  });
  assert.deepEqual(parseNvidiaSmiOutput('0, 0, 8192\n'), {
    utilPercent: 0,
    memUsedMiB: 0,
    memTotalMiB: 8192,
  });
  assert.equal(parseNvidiaSmiOutput('N/A, 1, 2\n'), null);
  assert.equal(parseNvidiaSmiOutput('35, , 8192\n'), null);
  assert.equal(parseNvidiaSmiOutput('35, 2048,\n'), null);
  assert.equal(parseNvidiaSmiOutput(''), null);
  assert.equal(parseNvidiaSmiOutput('1, 2'), null);
});

test('MonitorService reports the actual fractional nvidia-smi timeout', async () => {
  const service = new MonitorService({
    runner: async () => ({
      stdout: '',
      stderr: '',
      code: null,
      errorCode: null,
      timedOut: true,
      message: null,
    }),
  });
  const outcome = await service.getGpuAvailability();
  assert.equal(outcome.available, false);
  assert.match(outcome.detail, /超过 1\.5 秒/);
});

test('MonitorService exposes total GPU VRAM for auto model selection', async () => {
  const timers = makeFakeTimers();
  const service = new MonitorService({
    os: makeFakeOs([cpuSnapshot(false)]),
    runner: async () => gpuOk('35, 2048, 8192\n'),
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
    now: () => 1000,
  });
  assert.equal(await service.getGpuMemoryTotalMiB(), 8192);
  service.stop();

  const missing = new MonitorService({
    runner: async () => gpuMissing(),
  });
  assert.equal(await missing.getGpuMemoryTotalMiB(), null);
});

test('MonitorService aggregates CPU deltas, memory and nvidia-smi metrics', async () => {
  const timers = makeFakeTimers();
  const payloads = [];
  const runnerCalls = [];
  const os = makeFakeOs([cpuSnapshot(false), cpuSnapshot(true)]);
  const runner = async (command, args, options) => {
    runnerCalls.push({ command, args, options });
    return gpuOk();
  };
  const service = new MonitorService({
    os,
    runner,
    broadcast: (payload) => payloads.push(payload),
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
    now: () => 1000,
    cwd: 'C:/project',
  });

  service.start();
  await flush();

  assert.equal(timers.count, 1);
  assert.equal(runnerCalls.length, 1);
  assert.equal(runnerCalls[0].command, 'nvidia-smi');
  assert.deepEqual(runnerCalls[0].args, GPU_QUERY_ARGS);
  assert.equal(runnerCalls[0].options.shell, false);
  assert.equal(runnerCalls[0].options.timeoutMs, 1500);

  assert.equal(payloads.length, 1);
  const payload = payloads[0];
  assert.ok(Math.abs(payload.cpuPercent - 15) < 0.0001);
  assert.equal(payload.memTotalBytes, 16 * 1024 * 1024 * 1024);
  assert.equal(payload.memUsedBytes, 8 * 1024 * 1024 * 1024);
  assert.deepEqual(payload.gpu, {
    available: true,
    utilPercent: 35,
    memUsedMiB: 2048,
    memTotalMiB: 8192,
  });

  service.stop();
  assert.equal(timers.count, 0);
});

test('MonitorService degrades to gpu:null and retries nvidia-smi after 30s', async () => {
  const timers = makeFakeTimers();
  const payloads = [];
  let runnerCalls = 0;
  let now = 0;
  let available = false;
  const runner = async () => {
    runnerCalls += 1;
    return available ? gpuOk('50, 1024, 8192\n') : gpuMissing();
  };
  const service = new MonitorService({
    os: makeFakeOs([cpuSnapshot(false)]),
    runner,
    broadcast: (payload) => payloads.push(payload),
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
    now: () => now,
  });

  service.start();
  await flush();
  assert.equal(runnerCalls, 1);
  assert.equal(payloads.length, 1);
  assert.equal(payloads[0].gpu, null);

  now = 2000;
  timers.tick();
  await flush();
  assert.equal(runnerCalls, 1);
  assert.equal(payloads.length, 2);
  assert.equal(payloads[1].gpu, null);

  available = true;
  now = 30000;
  timers.tick();
  await flush();
  assert.equal(runnerCalls, 2);
  assert.equal(payloads.length, 3);
  assert.deepEqual(payloads[2].gpu, {
    available: true,
    utilPercent: 50,
    memUsedMiB: 1024,
    memTotalMiB: 8192,
  });

  service.stop();
});

test('MonitorService skips a GPU probe while the previous nvidia-smi call is in flight', async () => {
  const timers = makeFakeTimers();
  const payloads = [];
  let runnerCalls = 0;
  let resolveFirst = null;
  const runner = () => {
    runnerCalls += 1;
    return new Promise((resolve) => {
      resolveFirst = resolve;
    });
  };
  const service = new MonitorService({
    os: makeFakeOs([cpuSnapshot(false), cpuSnapshot(true), cpuSnapshot(true)]),
    runner,
    broadcast: (payload) => payloads.push(payload),
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
    now: () => 1000,
  });

  service.start();
  assert.equal(runnerCalls, 1);
  assert.equal(typeof resolveFirst, 'function');

  const second = await service.sampleOnce();
  assert.equal(runnerCalls, 1);
  assert.equal(second.gpu, null);
  assert.equal(payloads.length, 1);
  assert.equal(payloads[0].gpu, null);

  resolveFirst(gpuOk('20, 512, 4096\n'));
  await flush();
  assert.equal(runnerCalls, 1);
  assert.equal(payloads.length, 2);
  assert.deepEqual(payloads[1].gpu, {
    available: true,
    utilPercent: 20,
    memUsedMiB: 512,
    memTotalMiB: 4096,
  });

  service.stop();
});

test('MonitorService stops sampling and broadcasting after being disabled', async () => {
  const timers = makeFakeTimers();
  const payloads = [];
  let runnerCalls = 0;
  const service = new MonitorService({
    os: makeFakeOs([cpuSnapshot(false), cpuSnapshot(true)]),
    runner: async () => {
      runnerCalls += 1;
      return gpuOk();
    },
    broadcast: (payload) => payloads.push(payload),
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
    now: () => 1000,
  });

  service.start();
  await flush();
  assert.equal(payloads.length, 1);
  assert.equal(timers.count, 1);

  timers.tick();
  await flush();
  assert.equal(payloads.length, 2);

  const callsBeforeDisable = runnerCalls;
  service.setEnabled(false);
  assert.equal(timers.count, 0);

  timers.tick();
  await flush();
  assert.equal(await service.sampleOnce(), null);
  assert.equal(payloads.length, 2);
  assert.equal(runnerCalls, callsBeforeDisable);

  service.setEnabled(true);
  await flush();
  assert.equal(timers.count, 1);
  assert.ok(payloads.length >= 3);
  service.stop();
});

test('MonitorService pauses while hidden and resumes sampling', async () => {
  const timers = makeFakeTimers();
  const payloads = [];
  let visible = false;
  const service = new MonitorService({
    os: makeFakeOs([cpuSnapshot(false), cpuSnapshot(true), cpuSnapshot(true)]),
    runner: async () => gpuOk(),
    broadcast: (payload) => payloads.push(payload),
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
    now: () => 1000,
    shouldSample: () => visible,
  });

  service.start();
  await flush();
  assert.equal(payloads.length, 0);

  timers.tick();
  await flush();
  assert.equal(payloads.length, 0);

  visible = true;
  service.resume();
  await flush();
  assert.equal(payloads.length, 1);

  service.pause();
  timers.tick();
  await flush();
  assert.equal(payloads.length, 1);

  visible = true;
  service.resume();
  await flush();
  assert.equal(payloads.length, 2);

  service.stop();
});
