/**
 * 统一存储工厂
 *
 * 上层 Database 只依赖 KV 文档接口与 Blob 接口，不直接判断 Edge KV、
 * PostgreSQL 或 SQLite。驱动选择规则：
 *
 *   STORAGE_DRIVER=auto（默认）
 *     - Edge：完整 PG 配置优先，否则使用 BLOG_KV；PG 初始化失败可回退 KV。
 *     - Node/本地：完整 PG 配置优先，否则使用 SQLite。
 *   STORAGE_DRIVER=postgres|kv|sqlite
 *     - 显式指定时缺配置或初始化失败直接报错，不静默切换到其他数据库。
 *   STORAGE_FALLBACK=0
 *     - 关闭 auto 模式下的 Edge PG -> KV 兜底。
 *
 * 长连接/底层 binding/store 由 handle 持有；KV 包装带请求级缓存，因此每个
 * 请求应调用 createRequestStorage(handle) 创建新的 KV 实例，不能跨请求复用。
 */
import { CONFIG } from '../config.js';
import { KV, getKvBinding } from './kv.js';
import { BlobStorage } from './blob.js';
import { createPostgresBinding, resolvePostgresConfig } from './postgres.js';
import {
  StorageMetrics,
  createTimedBinding,
  storageTimingEnabled,
} from './metrics.js';

export const STORAGE_DRIVERS = ['auto', 'postgres', 'kv', 'sqlite'];

const DRIVER_ALIASES = {
  pg: 'postgres',
  postgresql: 'postgres',
  'edge-kv': 'kv',
  edgekv: 'kv',
  edge_kv: 'kv',
  local: 'sqlite',
};

const noop = () => {};

export function normalizeDriver(value, fallback = 'auto') {
  const raw = String(value || '').trim().toLowerCase();
  if (!raw) return fallback;
  const driver = DRIVER_ALIASES[raw] || raw;
  if (!STORAGE_DRIVERS.includes(driver)) {
    throw new Error(
      `不支持的 STORAGE_DRIVER="${value}"，可选：auto、postgres、kv、sqlite`
    );
  }
  return driver;
}

export function mergeStorageEnv(env = {}) {
  const nodeEnv = globalThis.process?.env || {};
  return { ...nodeEnv, ...env };
}

function missingPostgresError() {
  return new Error(
    '已选择 PostgreSQL 存储，但未找到完整的 MY_PG_URL / MY_PG_SECRET_KEY' +
    '（或自定义 PG_BINDING_ALIAS 对应的 URL、SECRET_KEY）。'
  );
}

function unsupportedSqliteOnEdgeError() {
  return new Error(
    'SQLite 是 Node/本地部署驱动，不能在 EdgeOne 边缘函数中使用；' +
    'EdgeOne 请使用 kv 或 postgres。'
  );
}

function missingKvError() {
  return new Error(
    `未找到 KV 绑定 "${CONFIG.KV_BINDING}"。请在 EdgeOne 控制台创建 KV 命名空间，` +
    `并以变量名 "${CONFIG.KV_BINDING}" 绑定到本项目。`
  );
}

/**
 * 纯驱动解析，便于测试。不会真正连接数据库。
 *
 * @param {object} options
 * @param {object} [options.env] 合并后的环境变量
 * @param {'edge'|'node'} [options.runtime]
 * @param {boolean} [options.pgAvailable] 可注入 PG 配置探测结果
 * @param {boolean} [options.kvAvailable] 可注入 KV 绑定探测结果
 */
export function resolveStorageDriver(options = {}) {
  const env = options.env || {};
  const runtime = options.runtime === 'node' ? 'node' : 'edge';
  const requested = normalizeDriver(env.STORAGE_DRIVER);
  const pgAvailable = options.pgAvailable
    ?? Boolean(resolvePostgresConfig(env));
  const kvAvailable = options.kvAvailable
    ?? safeHasKvBinding(env);

  if (requested === 'postgres') {
    if (!pgAvailable) throw missingPostgresError();
    return 'postgres';
  }

  if (requested === 'kv') {
    if (!kvAvailable) throw missingKvError();
    return 'kv';
  }

  if (requested === 'sqlite') {
    if (runtime === 'edge') throw unsupportedSqliteOnEdgeError();
    return 'sqlite';
  }

  // auto
  if (runtime === 'node') {
    return pgAvailable ? 'postgres' : 'sqlite';
  }

  if (pgAvailable) return 'postgres';
  if (kvAvailable) return 'kv';

  throw new Error(
    '未找到可用存储：请绑定 BLOG_KV，或配置 MY_PG_URL / MY_PG_SECRET_KEY；' +
    '本地 Node 部署可使用 SQLite。'
  );
}

function safeHasKvBinding(env) {
  try {
    getKvBinding(env);
    return true;
  } catch {
    return false;
  }
}

function fallbackAllowed({ requested, runtime, env }) {
  const setting = String(env.STORAGE_FALLBACK || '').trim().toLowerCase();
  if (setting === '0' || setting === 'false' || setting === 'off') return false;
  if (setting === '1' || setting === 'true' || setting === 'on') return true;
  // 默认只允许 Edge auto 模式从 PG 初始化失败回退到平台 KV，保持历史行为。
  return runtime === 'edge' && requested === 'auto';
}

/**
 * 创建长生命周期存储句柄。Node 下持有 SQLite 连接；Edge 下通常每请求创建。
 */
export async function createStorageHandle(inputEnv = {}, options = {}) {
  const env = mergeStorageEnv(inputEnv);
  const runtime = options.runtime === 'node' ? 'node' : 'edge';
  const requested = normalizeDriver(env.STORAGE_DRIVER);
  const logger = options.logger || console;
  const deps = {
    createPg: options.deps?.createPg || createPostgresBinding,
    getKvBinding: options.deps?.getKvBinding || getKvBinding,
    createSqliteHandle: options.createSqliteHandle,
  };

  let driver;
  try {
    driver = resolveStorageDriver({
      env,
      runtime,
      pgAvailable: options.pgAvailable,
      kvAvailable: options.kvAvailable,
    });
  } catch (error) {
    throw error;
  }

  if (driver === 'postgres') {
    try {
      const binding = await deps.createPg(env);
      if (!binding) throw missingPostgresError();
      return { driver, binding, close: noop };
    } catch (error) {
      const canFallback = fallbackAllowed({ requested, runtime, env });
      let kvBinding = null;
      if (canFallback) {
        try {
          kvBinding = deps.getKvBinding(env);
        } catch {
          kvBinding = null;
        }
      }

      if (!kvBinding) {
        throw error;
      }

      logger.error?.(
        '[storage] PostgreSQL 初始化失败，已回退 KV：',
        error?.message || error
      );
      return {
        driver: 'kv',
        binding: kvBinding,
        fallbackReason: error,
        close: noop,
      };
    }
  }

  if (driver === 'kv') {
    return {
      driver,
      binding: deps.getKvBinding(env),
      close: noop,
    };
  }

  if (driver === 'sqlite') {
    if (runtime === 'edge') throw unsupportedSqliteOnEdgeError();
    if (typeof deps.createSqliteHandle !== 'function') {
      throw new Error('SQLite 适配器未注册：Node 入口应传入 createSqliteHandle。');
    }

    const sqlitePath = options.sqlitePath || env.DB_PATH || 'data/blog.sqlite';
    return deps.createSqliteHandle(env, { sqlitePath });
  }

  throw new Error(`未实现的存储驱动：${driver}`);
}

/**
 * 基于长连接句柄创建请求级 KV/Blob 上下文。
 * KV 的请求缓存不能跨请求，因此不要缓存本函数返回的 kv 实例。
 */
export async function createRequestStorage(handle, options = {}) {
  if (!handle?.binding) {
    throw new Error('存储句柄缺少底层 KV binding');
  }

  const env = options.env || handle.env || {};
  const metrics = new StorageMetrics({
    enabled: options.timingEnabled ?? storageTimingEnabled(env),
  });
  const binding = createTimedBinding(handle.binding, metrics);
  const kv = new KV(binding);
  kv.metrics = metrics;
  let blob;

  if (handle.driver === 'sqlite') {
    blob = handle.blobFactory
      ? handle.blobFactory(kv)
      : new BlobStorage(kv);
    await blob.init?.();
  } else {
    blob = new BlobStorage(kv);
    // Blob 未绑定或 SDK 初始化失败时，BlobStorage 自身会降级到 KV。
    await blob.init().catch(() => {
      blob.mode = 'kv';
    });
  }

  return { driver: handle.driver, kv, blob, metrics };
}

/** Edge 每请求便捷入口：创建句柄 + 请求上下文。 */
export async function createStorage(env = {}, options = {}) {
  const handle = await createStorageHandle(env, {
    runtime: 'edge',
    ...options,
  });
  handle.env = env;
  const context = await createRequestStorage(handle, { ...options, env });
  return {
    ...context,
    handle,
    close: () => handle.close?.(),
  };
}

/** 启动探针：判断是否已安装；不初始化 Blob SDK。 */
export async function isStorageInstalled(handle) {
  const kv = new KV(handle.binding);
  return Boolean(await kv.getJSON('opt:installed'));
}
