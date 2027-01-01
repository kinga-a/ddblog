/**
 * 进程内自动备份调度器（本地长驻 Node 部署）。
 *
 * 只负责按固定间隔“唤醒”一次 runWebdavBackup；是否真的备份由
 * backup-schedule 的周期判断、失败退避和持久化锁决定，与外部 Cron
 * 调用 POST /internal/backup 走的是同一条执行路径，因此：
 *   - 未到点 / 已成功 / 退避中 / 锁占用都会安全跳过；
 *   - 与手动「立即备份」、外部 Cron 并发也不会重复上传。
 *
 * 注意：EdgeOne / Serverless 实例可能被平台冻结，不能依赖本定时器，
 * 云端仍应使用外部定时器调用 /internal/backup。
 */
import { runWebdavBackup } from './backup-runner.js';

/** 唤醒间隔：周期精度为分钟级，60s 足够，且失败退避后能较快重试 */
export const DEFAULT_TICK_MS = 60_000;

/** 启动后首次检查的延迟，避免和服务启动、SQLite 初始化抢资源 */
export const DEFAULT_START_DELAY_MS = 3_000;

/** 同一类未完成结果（如未配置 WebDAV、根密钥错误）的日志节流间隔 */
const WARN_THROTTLE_MS = 30 * 60_000;

const OFF_VALUES = new Set(['0', 'off', 'false', 'no', 'disabled']);

/**
 * 是否启用内置调度。默认开启；仅当 BACKUP_INTERNAL_SCHEDULER
 * 显式设为 0/off/false/no/disabled 时关闭。
 * @param {NodeJS.ProcessEnv|object} [env]
 */
export function internalSchedulerEnabled(env) {
  const source = env || (typeof process !== 'undefined' ? process.env : {});
  const value = String(source.BACKUP_INTERNAL_SCHEDULER ?? '').trim().toLowerCase();
  return !OFF_VALUES.has(value);
}

/**
 * 创建一个备份调度器。
 *
 * @param {object} options
 * @param {() => object} options.dbFactory 每次 tick 新建 Database（KV 读缓存为请求级，不能跨 tick 复用）
 * @param {(db:object)=>object|Promise<object>} [options.resolveMeta] 动态解析站点 meta（标题/URL）
 * @param {object} [options.meta] 固定 meta；未提供 resolveMeta 时使用
 * @param {object} [options.env] 传给 runWebdavBackup 的环境变量
 * @param {typeof runWebdavBackup} [options.run] 执行函数（测试注入）
 * @param {number} [options.intervalMs=60000] 周期；<=0 时只保留手动 tick
 * @param {number} [options.startDelayMs=3000] 启动后首次检查延迟；0 表示立即
 * @param {number} [options.warnThrottleMs=1800000] 同类告警日志节流
 * @param {object} [options.logger] 日志对象（默认 console）
 * @param {Function} [options.setTimer] / clearTimer 定时器注入（测试用）
 */
export function createBackupScheduler(options = {}) {
  const {
    dbFactory,
    resolveMeta = null,
    meta = {},
    env,
    run = runWebdavBackup,
    intervalMs = DEFAULT_TICK_MS,
    startDelayMs = DEFAULT_START_DELAY_MS,
    warnThrottleMs = WARN_THROTTLE_MS,
    logger = console,
    setTimer = (fn, ms) => setInterval(fn, ms),
    clearTimer = (handle) => clearInterval(handle),
    setDelay = (fn, ms) => setTimeout(fn, ms),
    clearDelay = (handle) => clearTimeout(handle),
  } = options;

  let running = false;
  let started = false;
  let stopped = false;
  let intervalHandle = null;
  let startHandle = null;
  /** @type {Map<string, number>} 同类告警上次输出时间，避免每分钟刷日志 */
  const lastWarnAt = new Map();

  function throttledWarn(kind, message) {
    const now = Date.now();
    const last = lastWarnAt.get(kind) || 0;
    if (now - last < warnThrottleMs) return;
    lastWarnAt.set(kind, now);
    if (kind.startsWith('ex:')) logger.error?.(message);
    else logger.warn?.(message);
  }

  /** 执行一次检查；任何异常都被吞掉，不能让定时器冒泡成 unhandledRejection */
  async function tick() {
    if (running || stopped) return;
    if (typeof dbFactory !== 'function') return;
    running = true;
    const db = dbFactory();
    try {
      const resolvedMeta =
        typeof resolveMeta === 'function' ? await resolveMeta(db) : meta;
      const result = await run({
        db,
        env,
        meta: resolvedMeta || {},
        reason: 'schedule',
      });

      if (!result || result.skipped) {
        // 未到点 / 已成功 / 退避 / 锁占用：正常空转，不打日志
        return;
      }
      if (result.ok) {
        if (result.fileName) {
          lastWarnAt.clear();
          logger.log?.(`[backup] 自动备份成功：${result.fileName}`);
        }
        return;
      }
      // 未配置 WebDAV(400)、根密钥错误/执行失败(422) 等：runner 已落库状态，
      // 失败事件还会走通知；这里仅节流输出到本地日志，避免每分钟重复。
      const detail = String(result.error || result.status || '未知原因');
      throttledWarn(`fail:${detail}`, `[backup] 自动备份未完成：${detail}`);
    } catch (e) {
      const detail = String(e?.message || e);
      throttledWarn(`ex:${detail}`, `[backup] 调度异常：${detail}`);
    } finally {
      running = false;
    }
  }

  function start() {
    if (started || stopped) return api;
    started = true;

    if (intervalMs > 0) {
      intervalHandle = setTimer(tick, intervalMs);
      intervalHandle?.unref?.();
    }
    if (startDelayMs > 0) {
      startHandle = setDelay(() => {
        startHandle = null;
        void tick();
      }, startDelayMs);
      startHandle?.unref?.();
    } else {
      void tick();
    }
    return api;
  }

  function stop() {
    stopped = true;
    if (intervalHandle) clearTimer(intervalHandle);
    if (startHandle) clearDelay(startHandle);
    intervalHandle = null;
    startHandle = null;
    return api;
  }

  const api = { start, stop, tick, isRunning: () => running };
  return api;
}
