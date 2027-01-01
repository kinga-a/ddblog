/**
 * 进程内备份调度器：开关解析 / tick 行为 / 防重入 / 日志节流 / start-stop
 *
 *   node --test tests/test-backup-scheduler.mjs
 *
 * 不连数据库、不发网络：dbFactory、run、定时器与 logger 全部注入。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createBackupScheduler,
  internalSchedulerEnabled,
  DEFAULT_TICK_MS,
} from '../src/backup-scheduler.js';

function fakeDb() {
  return { options: { title: 't' } };
}

function recordingRun(impl) {
  const calls = [];
  const run = async (args) => {
    calls.push(args);
    return impl ? impl(args) : { ok: true, fileName: 'x.json' };
  };
  return { run, calls };
}

function recordingLogger() {
  const logs = { log: [], warn: [], error: [] };
  return {
    logs,
    logger: {
      log: (...a) => logs.log.push(a.join(' ')),
      warn: (...a) => logs.warn.push(a.join(' ')),
      error: (...a) => logs.error.push(a.join(' ')),
    },
  };
}

test('internalSchedulerEnabled 默认开启，仅显式关闭值才关闭', () => {
  assert.equal(internalSchedulerEnabled({}), true);
  assert.equal(internalSchedulerEnabled({ BACKUP_INTERNAL_SCHEDULER: '' }), true);
  for (const off of ['0', 'off', 'OFF', ' false ', 'no', 'disabled']) {
    assert.equal(
      internalSchedulerEnabled({ BACKUP_INTERNAL_SCHEDULER: off }),
      false,
      `${off} 应关闭`
    );
  }
  for (const on of ['1', 'true', 'on', 'yes', 'anything-else']) {
    assert.equal(
      internalSchedulerEnabled({ BACKUP_INTERNAL_SCHEDULER: on }),
      true,
      `${on} 应开启`
    );
  }
});

test('tick 以 schedule 原因调用 run，并透传 db/env/固定 meta', async () => {
  const { run, calls } = recordingRun();
  const env = { INTERNAL_CRON_TOKEN: 't' };
  const scheduler = createBackupScheduler({
    dbFactory: fakeDb,
    env,
    meta: { title: '站点', primaryUrl: 'http://x' },
    run,
    startDelayMs: -1, // 不自动调度
  });

  await scheduler.tick();

  assert.equal(calls.length, 1);
  assert.equal(calls[0].reason, 'schedule');
  assert.equal(calls[0].env, env);
  assert.deepEqual(calls[0].meta, { title: '站点', primaryUrl: 'http://x' });
  assert.equal(typeof calls[0].db, 'object');
});

test('resolveMeta 优先于固定 meta，可按 db 动态异步解析', async () => {
  const { run, calls } = recordingRun();
  const scheduler = createBackupScheduler({
    dbFactory: fakeDb,
    meta: { title: '旧' },
    resolveMeta: async (db) => ({ title: db.options.title, primaryUrl: 'u' }),
    run,
  });

  await scheduler.tick();

  assert.deepEqual(calls[0].meta, { title: 't', primaryUrl: 'u' });
});

test('skipped 与无 fileName 的成功都不打成功日志', async () => {
  const { logger, logs } = recordingLogger();

  const skipped = createBackupScheduler({
    dbFactory: fakeDb,
    run: async () => ({ ok: true, skipped: 'before_time' }),
    logger,
  });
  await skipped.tick();
  assert.equal(logs.log.length, 0);
  assert.equal(logs.warn.length, 0);

  const noFile = createBackupScheduler({
    dbFactory: fakeDb,
    run: async () => ({ ok: true }),
    logger,
  });
  await noFile.tick();
  assert.equal(logs.log.length, 0);
});

test('实际备份成功输出一行日志', async () => {
  const { logger, logs } = recordingLogger();
  const scheduler = createBackupScheduler({
    dbFactory: fakeDb,
    run: async () => ({ ok: true, fileName: '5iblog-20270101.json' }),
    logger,
  });

  await scheduler.tick();
  assert.equal(logs.log.length, 1);
  assert.match(logs.log[0], /5iblog-20270101\.json/);
});

test('run 抛异常时 tick 不向外抛，并记 error', async () => {
  const { logger, logs } = recordingLogger();
  const scheduler = createBackupScheduler({
    dbFactory: fakeDb,
    run: async () => { throw new Error('boom'); },
    logger,
    warnThrottleMs: 0,
  });

  await assert.doesNotReject(() => scheduler.tick());
  assert.equal(logs.error.length, 1);
  assert.match(logs.error[0], /boom/);
});

test('上一次备份未结束时，重入 tick 不重复调用 run', async () => {
  let resolveRun;
  const inFlight = new Promise((r) => { resolveRun = r; });
  let calls = 0;
  const scheduler = createBackupScheduler({
    dbFactory: fakeDb,
    run: () => {
      calls += 1;
      return inFlight;
    },
  });

  const p1 = scheduler.tick();
  const p2 = scheduler.tick(); // running 中，直接返回
  assert.equal(scheduler.isRunning(), true);
  assert.equal(calls, 1);

  resolveRun({ ok: true, fileName: 'a.json' });
  await Promise.all([p1, p2]);
  assert.equal(scheduler.isRunning(), false);

  await scheduler.tick();
  assert.equal(calls, 2);
});

test('相同失败原因在节流窗口内只告警一次，不同原因各自告警', async () => {
  const { logger, logs } = recordingLogger();
  const scheduler = createBackupScheduler({
    dbFactory: fakeDb,
    run: async () => ({ ok: false, status: 400, error: '尚未配置 WebDAV' }),
    logger,
    warnThrottleMs: 60_000,
  });

  await scheduler.tick();
  await scheduler.tick();
  assert.equal(logs.warn.length, 1);
  assert.match(logs.warn[0], /尚未配置 WebDAV/);

  // 切换为另一类错误，应立即再报一次
  const other = createBackupScheduler({
    dbFactory: fakeDb,
    run: async () => ({ ok: false, status: 422, error: '解密失败' }),
    logger,
    warnThrottleMs: 60_000,
  });
  await other.tick();
  assert.equal(logs.warn.length, 2);
  assert.match(logs.warn[1], /解密失败/);
});

test('start 按间隔注册定时器且幂等，stop 清理；startDelayMs=0 立即检查', async () => {
  const { run, calls } = recordingRun();
  const intervals = [];
  const timeouts = [];
  const clearedIntervals = [];
  const clearedTimeouts = [];

  const scheduler = createBackupScheduler({
    dbFactory: fakeDb,
    run,
    intervalMs: DEFAULT_TICK_MS,
    startDelayMs: 0,
    setTimer: (cb, ms) => { const h = { cb, ms }; intervals.push(h); return h; },
    clearTimer: (h) => clearedIntervals.push(h),
    setDelay: (cb, ms) => { const h = { cb, ms }; timeouts.push(h); return h; },
    clearDelay: (h) => clearedTimeouts.push(h),
  });

  scheduler.start();
  scheduler.start(); // 幂等：不重复注册
  assert.equal(intervals.length, 1);
  assert.equal(intervals[0].ms, DEFAULT_TICK_MS);

  // startDelayMs=0 走 void tick()，等微任务排空
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(calls.length, 1);

  // 手动触发周期回调
  await intervals[0].cb();
  assert.equal(calls.length, 2);

  scheduler.stop();
  assert.equal(clearedIntervals.length, 1);
});

test('startDelayMs>0 时先注册延时，stop 可取消', () => {
  const { run } = recordingRun();
  const timeouts = [];
  const clearedTimeouts = [];
  const scheduler = createBackupScheduler({
    dbFactory: fakeDb,
    run,
    intervalMs: 0, // 不注册周期
    startDelayMs: 5000,
    setTimer: () => { throw new Error('不应注册 interval'); },
    clearTimer: () => {},
    setDelay: (cb, ms) => { const h = { cb, ms }; timeouts.push(h); return h; },
    clearDelay: (h) => clearedTimeouts.push(h),
  });

  scheduler.start();
  assert.equal(timeouts.length, 1);
  assert.equal(timeouts[0].ms, 5000);
  scheduler.stop();
  assert.equal(clearedTimeouts.length, 1);
});
