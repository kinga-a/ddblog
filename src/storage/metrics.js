/**
 * 请求级存储调用指标。
 *
 * 只统计驱动方法、耗时、错误和批量条数，不记录 key/value，避免把文章 slug、
 * 用户名或邮箱索引写进日志。Edge 每个请求创建一个 Metrics 并包在底层 binding 外；
 * Node 长连接 client/store 可跨请求复用，但 KV/Database 仍是请求级实例。
 */

const TRACKED_METHODS = new Set([
  'get',
  'getBatch',
  'put',
  'putBatch',
  'delete',
  'list',
  'increment',
  'findPostDataByCid',
  'findPostDataBySlug',
  'listPostsProjection',
  'listPostsByStat',
  'listCommentsProjection',
  'listMetasProjection',
  'findMetaBySlug',
  'getMetasBatchProjection',
  'listUsersProjection',
]);

function round(value) {
  return Math.round(value * 10) / 10;
}

function itemCount(method, args, result) {
  try {
    if (method === 'getBatch') {
      if (result instanceof Map) return result.size;
      if (Array.isArray(result)) return result.length;
      return result ? Object.keys(result).length : 0;
    }
    if (method === 'list') return Array.isArray(result?.keys) ? result.keys.length : 0;
    if (method === 'putBatch') return Array.isArray(args?.[0]) ? args[0].length : 0;
    if (method === 'deleteBatch') return Array.isArray(args?.[0]) ? args[0].length : 0;
    if (method === 'get' || method === 'put' || method === 'delete') return 1;
    if (method.startsWith('find')) return result ? 1 : 0;
    // 投影读：{ total, rows } 或文档数组
    if (Array.isArray(result?.rows)) return result.rows.length;
    if (Array.isArray(result)) return result.length;
  } catch {
    return 0;
  }
  return 0;
}

export class StorageMetrics {
  constructor({ enabled = false } = {}) {
    this.enabled = Boolean(enabled);
    this.startedAt = Date.now();
    this.calls = 0;
    this.errors = 0;
    this.totalMs = 0;
    this.maxMs = 0;
    this.items = 0;
    this.ops = new Map();
  }

  record(method, durationMs, { ok = true, items = 0 } = {}) {
    if (!this.enabled) return;

    const ms = Math.max(0, durationMs);
    this.calls += 1;
    this.totalMs += ms;
    this.maxMs = Math.max(this.maxMs, ms);
    this.items += items;
    if (!ok) this.errors += 1;

    let op = this.ops.get(method);
    if (!op) {
      op = { count: 0, errors: 0, ms: 0, maxMs: 0, items: 0 };
      this.ops.set(method, op);
    }
    op.count += 1;
    op.ms += ms;
    op.maxMs = Math.max(op.maxMs, ms);
    op.items += items;
    if (!ok) op.errors += 1;
  }

  summary() {
    if (!this.enabled) return null;

    const ops = {};
    for (const [name, op] of [...this.ops.entries()].sort((a, b) => b[1].ms - a[1].ms)) {
      ops[name] = {
        count: op.count,
        errors: op.errors,
        ms: round(op.ms),
        maxMs: round(op.maxMs),
        items: op.items,
      };
    }

    return {
      calls: this.calls,
      errors: this.errors,
      ms: round(this.totalMs),
      maxMs: round(this.maxMs),
      items: this.items,
      ops,
    };
  }
}

/**
 * 用 Proxy 包装底层 binding，避免在 PG/KV/SQLite 每个方法里重复计时代码。
 * 未开启指标时原样返回，不增加调用栈包装。
 */
export function createTimedBinding(binding, metrics) {
  if (!binding || !metrics?.enabled) return binding;

  return new Proxy(binding, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);
      if (
        typeof property !== 'string' ||
        !TRACKED_METHODS.has(property) ||
        typeof value !== 'function'
      ) {
        return value;
      }

      return async function timedMethod(...args) {
        const start = performance.now();
        let ok = true;
        let result;
        let items = 0;
        try {
          result = await value.apply(target, args);
          items = itemCount(property, args, result);
          return result;
        } catch (error) {
          ok = false;
          items = itemCount(property, args);
          throw error;
        } finally {
          metrics.record(property, performance.now() - start, { ok, items });
        }
      };
    },
  });
}

export function storageTimingEnabled(env = {}) {
  const fromEnv = env.STORAGE_TIMING;
  const fromProcess = globalThis.process?.env?.STORAGE_TIMING;
  const value = String(fromEnv ?? fromProcess ?? '').trim().toLowerCase();
  if (value === '1' || value === 'true' || value === 'on' || value === 'debug') return true;
  if (value === '0' || value === 'false' || value === 'off') return false;

  // 未显式设置时，debug 日志级别自动输出存储汇总；info 默认不输出。
  const logLevel = String(
    env.LOG_LEVEL ?? globalThis.process?.env?.LOG_LEVEL ?? '',
  ).trim().toLowerCase();
  return logLevel === 'debug';
}
