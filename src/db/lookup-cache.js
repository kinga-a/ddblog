/**
 * 低频公共投影的短 TTL 缓存（用户、分类/标签）。
 *
 * 为什么单独做一层：Edge 每请求都会新建 PG binding/client，不能像索引缓存那样
 * 按 binding 对象做 WeakMap；生产环境用 PG Data API 的 host 作为跨请求作用域，
 * 同一 isolate 内的后续请求可复用。测试/未知驱动退化为 Database 实例级缓存。
 *
 * 只缓存只读投影结果与进行中的 Promise；空数组/null/异常不缓存，避免迁移未完成
 * 或一次 RPC 抖动被 TTL 放大。写入方法通过 clear() 主动失效，TTL 仅兜底其他边缘节点。
 */

const GLOBAL_CACHES = new Map();

export function lookupScope(kv) {
  try {
    const raw = kv?.binding?.client?.url;
    if (!raw) return null;
    return `pg:${new URL(raw).host}`;
  } catch {
    return null;
  }
}

export class LookupCache {
  constructor({ ttlMs = 0, scope = null } = {}) {
    this.ttlMs = Number.isFinite(ttlMs) ? ttlMs : 0;
    this.scope = scope;
    this.local = new Map();
  }

  #map() {
    if (!this.ttlMs || this.ttlMs <= 0) return null;
    if (this.scope) {
      let cache = GLOBAL_CACHES.get(this.scope);
      if (!cache) {
        cache = new Map();
        GLOBAL_CACHES.set(this.scope, cache);
      }
      return cache;
    }
    return this.local;
  }

  clear() {
    this.#map()?.clear();
  }

  /**
   * @param {string} key 缓存键（含查询参数）
   * @param {() => Promise<unknown>} producer 实际查询
   */
  async wrap(key, producer) {
    const cache = this.#map();
    if (!cache) return producer();

    const now = Date.now();
    const hit = cache.get(key);
    if (hit && now - hit.at < this.ttlMs) return hit.value;

    const value = Promise.resolve().then(producer);
    cache.set(key, { at: now, value });

    value.then(
      (result) => {
        // 空结果可能是投影未回填/异常后的回退信号，不做正向缓存。
        const empty = result == null
          || (Array.isArray(result) && result.length === 0);
        if (empty && cache.get(key)?.value === value) cache.delete(key);
      },
      () => {
        if (cache.get(key)?.value === value) cache.delete(key);
      }
    );

    return value;
  }
}

/** 测试隔离用 */
export function clearAllLookupCaches() {
  GLOBAL_CACHES.clear();
}
