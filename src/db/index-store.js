/**
 * 索引缓存层 —— idx:posts / idx:metas / idx:cmts 的读取缓存与失效。
 *
 * - 按底层存储 binding 隔离的进程内缓存，避免每次列表/搜索/MCP 都 JSON.parse 整份索引；
 *   Node 长生命周期句柄跨请求复用同一 binding，缓存仍然有效；
 *   不同博客/不同存储实例的 binding 不同，索引不会互相污染
 *   （曾用模块级全局 Map，同一 isolate 内多实例会串数据）；
 * - 写点主动失效，5 秒 TTL 兜底多实例/外部写入；
 * - 返回浅拷贝，调用方可以安全地 filter/sort。
 */
const CACHES = new WeakMap();
export const INDEX_CACHE_TTL = 5000;

export function createIndexStore(kv) {
  const scope = kv?.binding || kv;
  let CACHE = CACHES.get(scope);
  if (!CACHE) {
    CACHE = new Map();
    CACHES.set(scope, CACHE);
  }
  return {
    async load(key) {
      const now = Date.now();
      const hit = CACHE.get(key);
      if (hit && now - hit.at < INDEX_CACHE_TTL) {
        return Array.isArray(hit.data) ? [...hit.data] : hit.data;
      }
      const stored = await kv.getJSON(key);
      const data = stored == null ? [] : stored;
      CACHE.set(key, { data, at: now });
      return Array.isArray(data) ? [...data] : data;
    },
    async put(key, value) {
      await kv.putJSON(key, value);
      CACHE.delete(key);
    },
    invalidate(key) {
      CACHE.delete(key);
    },
  };
}