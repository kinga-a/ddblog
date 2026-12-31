/**
 * KV 存储封装 —— EdgeOne Pages KV
 * 绑定方式：控制台创建 KV 命名空间并绑定到项目，变量名 BLOG_KV（可在 src/config.js 修改）
 * 兼容两种访问形式：context.env.BLOG_KV 或全局变量 BLOG_KV
 */
import { CONFIG } from '../config.js';

/**
 * EdgeOne KV 的 delete 在部分部署上会稳定返回 system_error_111（线上已复现：
 * 退出登录 500、回收站恢复/彻底删除失败）。删除失败时改写成这条墓碑记录，
 * 读路径把墓碑当作「不存在」，语义与真正删除一致。
 */
const TOMBSTONE = '{"__deleted":1}';

async function runWithConcurrency(items, concurrency, worker) {
  if (!items.length) return;
  const limit = Math.max(1, Math.min(concurrency, items.length));
  let nextIndex = 0;
  const runners = Array.from({ length: limit }, async () => {
    while (nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      await worker(items[index], index);
    }
  });
  await Promise.all(runners);
}

export class KV {
  constructor(binding) {
    this.binding = binding;
    // 请求级读缓存：KV 实例随请求创建（main.js 每次 onRequest 都新建），
    // 同一请求内同一 key 只真正读一次——首页渲染会反复读文章/评论/分类索引
    // 与统计全表，没有这层缓存时每次都是整表重复读。写/删时同步更新缓存，
    // 保证同请求内读到自己刚写的数据；缓存存 Promise 以合并并发重复读。
    this._memo = new Map();
  }
  async get(key, type = 'text') {
    const memoKey = `${type}:${key}`;
    const hit = this._memo.get(memoKey);
    if (hit) return hit;
    const p = Promise.resolve().then(async () => {
      try {
        const value = await this.binding.get(key, { type });
        // 墓碑记录视为不存在
        if (type === 'json') return value && value.__deleted ? null : value;
        return value === TOMBSTONE ? null : value;
      } catch (err) {
        if (type !== 'json') throw err;

        // 兼容坏数据：旧版恢复可能把 JSON 字符串写成裸文本。
        // 仅把“内容无法解析”降级为 null；第二次读取仍是 KV 服务异常时继续抛出，
        // 避免把网络、权限或限流故障误判成 key 不存在。
        const text = await this.binding.get(key, { type: 'text' });
        if (text == null || text === TOMBSTONE) return null;

        try {
          const parsed = JSON.parse(text);
          return parsed && parsed.__deleted ? null : parsed;
        } catch {
          return null;
        }
      }
    });
    this._memo.set(memoKey, p);
    p.catch(() => {
      if (this._memo.get(memoKey) === p) this._memo.delete(memoKey);
    });
    return p;
  }
  async getJSON(key) {
    return await this.get(key, 'json');
  }

  /** 用关系表查询结果预热 KV 请求缓存，避免随后按 cid 再发起一次文档读取。 */
  primeJSON(key, value) {
    if (value === undefined) return;
    this._memo.set(`json:${key}`, Promise.resolve(value));
    this._memo.set(`text:${key}`, Promise.resolve(JSON.stringify(value)));
  }

  async put(key, value) {
    await this.binding.put(key, value);
    this._memo.set(`text:${key}`, Promise.resolve(value));
    this._memo.delete(`json:${key}`);
  }
  async putJSON(key, obj) {
    const text = JSON.stringify(obj);
    await this.binding.put(key, text);
    this._memo.set(`json:${key}`, Promise.resolve(obj));
    this._memo.set(`text:${key}`, Promise.resolve(text));
  }
  /**
   * 原子自增。PG/SQLite binding 提供 increment RPC/原子 SQL；Edge KV 没有该能力，
   * 退化为请求内读改写（与历史行为一致）。
   */
  async increment(key, by = 1) {
    if (typeof this.binding.increment === 'function') {
      return await this.binding.increment(String(key), Number(by) || 1);
    }

    const delta = Number(by) || 1;
    const current = parseInt(await this.get(key), 10) || 0;
    const next = current + delta;
    await this.put(key, String(next));
    return next;
  }

  async delete(key) {
    let removed = false;
    try {
      await this.binding.delete(key);
      removed = true;
    } catch {
      // EdgeOne KV delete 失败（system_error_111）时退化为墓碑写入
    }
    if (!removed) await this.binding.put(key, TOMBSTONE);
    // 同请求内后续读取直接得到「不存在」，避免 KV 传播延迟读到旧值
    this._memo.set(`text:${key}`, Promise.resolve(null));
    this._memo.set(`json:${key}`, Promise.resolve(null));
  }

  /** 批量获取多个 key（优先底层单语句批量读，否则受限并发并复用请求级缓存） */
  async getBatch(keys, { concurrency = 16 } = {}) {
    if (!keys.length) return new Map();

    if (typeof this.binding.getBatch === 'function') {
      try {
        const nativeValues = await this.binding.getBatch(keys, 'json');
        const values = keys.map((key) => {
          let value = nativeValues instanceof Map
            ? nativeValues.get(key)
            : nativeValues?.[key];
          if (value && value.__deleted) value = null;
          value = value ?? null;
          this._memo.set(`json:${key}`, Promise.resolve(value));
          return value;
        });
        return new Map(keys.map((key, index) => [key, values[index]]));
      } catch {
        // 旧版绑定或 IN 查询受限时降级为并发单 key 读取，保持接口可用。
      }
    }

    const values = new Array(keys.length);
    await runWithConcurrency(keys, concurrency, async (key, index) => {
      values[index] = await this.getJSON(key);
    });
    return new Map(keys.map((key, index) => [key, values[index]]));
  }

  /**
   * 批量写入多个 key。
   * entries 为 [key, JSON 对象]；底层支持原生批量写时只传序列化后的字符串。
   */
  async putBatch(entries, { concurrency = 8 } = {}) {
    if (!entries.length) return;

    if (typeof this.binding.putBatch === 'function') {
      const rows = [];
      for (const [key, value] of entries) {
        const text = JSON.stringify(value);
        this._memo.set(`json:${key}`, Promise.resolve(value));
        this._memo.set(`text:${key}`, Promise.resolve(text));
        rows.push([key, text]);
      }
      await this.binding.putBatch(rows);
      return;
    }

    await runWithConcurrency(entries, concurrency, ([key, value]) => this.putJSON(key, value));
  }

  /** 批量删除多个 key（受限并发，保留 Edge KV 墓碑降级逻辑） */
  async deleteBatch(keys, { concurrency = 8 } = {}) {
    if (!keys.length) return;
    await runWithConcurrency(keys, concurrency, (key) => this.delete(key));
  }

  /** 前缀遍历所有 key（自动翻页，平台限制单页最大 256） */
  async listKeys(prefix = '', limit = 10000) {
    const out = [];
    let cursor;
    let complete = false;
    while (!complete && out.length < limit) {
      // EdgeOne KV 单页 limit 最大 256
      const pageLimit = Math.min(256, limit - out.length);
      const opts = { prefix, limit: pageLimit };
      if (cursor) opts.cursor = cursor;
      const res = await this.binding.list(opts);
      if (!res) break;
      for (const k of res.keys || []) out.push(k.key);
      complete = res.complete !== false;
      cursor = res.cursor;
      if (complete || !cursor) break;
    }
    return out;
  }
}

/** 从请求上下文或全局对象解析原始 EdgeOne KV 绑定 */
export function getKvBinding(env) {
  const name = CONFIG.KV_BINDING;
  let binding = null;
  if (env) {
    binding = env[name] || env[name.toLowerCase()] || null;
  }
  if (!binding && typeof globalThis !== 'undefined') {
    binding = globalThis[name] || null;
  }
  if (!binding) {
    throw new Error(
      `[5iblog] 未找到 KV 绑定 "${name}"。请在 EdgeOne 控制台创建 KV 命名空间并以变量名 "${name}" 绑定到本项目。`
    );
  }
  return binding;
}

/** 从请求上下文中解析 KV 绑定并包装为文档存储 */
export function getKV(env) {
  return new KV(getKvBinding(env));
}
