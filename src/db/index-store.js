/**
 * 索引缓存层 —— idx:posts / idx:metas / idx:cmts 的读取缓存与失效。
 *
 * - 进程内缓存，避免每次列表/搜索/MCP 都 JSON.parse 整份索引；
 * - 写点主动失效，5 秒 TTL 兜底多实例/外部写入；
 * - 返回浅拷贝，调用方可以安全地 filter/sort。
 */
const CACHE = new Map();
export const INDEX_CACHE_TTL = 5000;

export function createIndexStore(kv) {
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