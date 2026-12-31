/**
 * EdgeOne Makers PostgreSQL KV 绑定
 *
 * ddblog 的业务层长期建立在 KV 文档模型上。第一阶段不强行重写 50+ 个
 * Database 方法，而是让 PostgreSQL 实现与 EdgeOne KV / SQLiteBinding 相同的
 * 最小契约（get/put/delete/list/increment），从而：
 *   - Database、备份恢复、索引和控制器无需分叉；
 *   - EdgeOne PG 通过官方 HTTPS Data API 访问，不需要 TCP 连接池；
 *   - 后续可在同一库内逐步增加关系表，把热点查询从 JSON 文档迁移出去。
 *
 * 建表与原子自增函数见 db/migrations/0001_kv.sql。
 */

const DEFAULT_ALIAS = 'MY_PG';

function escapeLikePattern(prefix) {
  return String(prefix).replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function throwSdkError(action, error) {
  const message = error?.message || String(error || 'unknown error');
  const err = new Error(`PostgreSQL KV ${action} 失败：${message}`);
  err.cause = error;
  throw err;
}

function parseJsonValue(value) {
  if (value == null) return null;
  try {
    return JSON.parse(String(value));
  } catch {
    return null;
  }
}

function chunkRowsBySize(rows, maxCount = 25, maxBytes = 400_000) {
  const chunks = [];
  let current = [];
  let bytes = 0;

  for (const row of rows) {
    const rowBytes = new TextEncoder().encode(JSON.stringify(row)).byteLength;
    if (
      current.length > 0 &&
      (current.length >= maxCount || bytes + rowBytes > maxBytes)
    ) {
      chunks.push(current);
      current = [];
      bytes = 0;
    }
    current.push(row);
    bytes += rowBytes;
  }
  if (current.length) chunks.push(current);
  return chunks;
}

export class PgKvBinding {
  /**
   * @param {object} client @edgeone/makers-pg 客户端或兼容 query builder
   * @param {{table?: string, incrementRpc?: string}} [options]
   */
  constructor(client, options = {}) {
    this.client = client;
    this.table = options.table || 'kv';
    this.postsTable = options.postsTable || 'posts';
    this.incrementRpc = options.incrementRpc || 'kv_increment';
    this.postsListRpc = options.postsListRpc || 'ddblog_post_list';
    this.postsStatListRpc = options.postsStatListRpc || 'ddblog_post_list_by_stat';
    this.commentsTable = options.commentsTable || 'comments';
    this.commentsListRpc = options.commentsListRpc || 'ddblog_comment_list';
    this.metasTable = options.metasTable || 'metas';
    this.usersTable = options.usersTable || 'users';
  }

  async get(key, type = 'text') {
    const mode = typeof type === 'string' ? type : type?.type || 'text';
    const { data, error } = await this.client
      .from(this.table)
      .select('value')
      .eq('key', String(key))
      .maybeSingle();

    if (error) throwSdkError('get', error);
    if (!data || data.value == null) return null;

    const value = String(data.value);
    if (mode === 'json' || mode === 'array') return JSON.parse(value);
    if (mode === 'arrayBuffer') return new TextEncoder().encode(value).buffer;
    return value;
  }

  /**
   * 批量读取。Database 的一次列表渲染会按统计、分类、标签、评论发起多组
   * key 查询；用 PostgREST 的 in 过滤把同组 SELECT 合并，避免几十次串行往返。
   * 返回值与 get(keys, 'json') 的解析结果对齐，缺失 key 不放入 Map。
   */
  async getBatch(keys, type = 'json') {
    const mode = typeof type === 'string' ? type : type?.type || 'json';
    const uniqueKeys = [...new Set((keys || []).map((key) => String(key)))];
    const result = new Map();
    if (!uniqueKeys.length) return result;

    const chunkSize = 100;
    for (let i = 0; i < uniqueKeys.length; i += chunkSize) {
      const chunk = uniqueKeys.slice(i, i + chunkSize);
      const { data, error } = await this.client
        .from(this.table)
        .select('key,value')
        .in('key', chunk);

      if (error) {
        throwSdkError(
          `getBatch 第 ${Math.floor(i / chunkSize) + 1} 块（${chunk[0]} 等 ${chunk.length} 项）`,
          error,
        );
      }

      for (const row of Array.isArray(data) ? data : []) {
        if (!row || row.key == null) continue;
        const raw = String(row.value);
        result.set(row.key, mode === 'text' ? raw : parseJsonValue(raw));
      }
    }
    return result;
  }

  /**
   * 从 posts 关系投影按 cid 读取完整文档。
   * 投影异常时由上层回退 public.kv，因此这里只负责 Data API 访问与错误包装。
   */
  async findPostDataByCid(cid) {
    const { data, error } = await this.client
      .from(this.postsTable)
      .select('data')
      .eq('cid', Number(cid))
      .maybeSingle();

    if (error) throwSdkError('posts.findByCid', error);
    return data?.data ?? null;
  }

  /**
   * 按 slug + 内容类型读取最新一篇。旧索引按 created 倒序取首个同 slug 记录，
   * 关系查询使用 created_sec/cid 排序保持相同选择口径。
   */
  async findPostDataBySlug(slug, type = 'post') {
    const { data, error } = await this.client
      .from(this.postsTable)
      .select('data')
      .eq('slug', String(slug))
      .eq('type', String(type))
      .order('created_sec', { ascending: false })
      .order('cid', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (error) throwSdkError('posts.findBySlug', error);
    return data?.data ?? null;
  }

  /**
   * 列表投影查询：筛选/排序/分页/计数在 PG 内完成（0003 迁移的 RPC），
   * 返回 { total, rows: [完整 post 文档...] }。派生字段由 JS 层计算。
   */
  async listPostsProjection(q = {}) {
    const { data, error } = await this.client.rpc(this.postsListRpc, {
      p_query: q,
    });
    if (error) throwSdkError('posts.list', error);

    const payload = Array.isArray(data) ? data[0] : data;
    const result = payload?.[this.postsListRpc] ?? payload;
    if (!result || typeof result !== 'object' || !Array.isArray(result.rows)) {
      throw new Error('PostgreSQL posts.list 返回了非法结构');
    }
    return { total: Number(result.total) || 0, rows: result.rows };
  }

  /** 解包 RPC 返回的 { total, rows }，兼容 Data API 的数组/函数名包裹两种形态。 */
  #unwrapRowsPayload(data, rpcName, action) {
    const payload = Array.isArray(data) ? data[0] : data;
    const result = payload?.[rpcName] ?? payload;
    if (!result || typeof result !== 'object' || !Array.isArray(result.rows)) {
      throw new Error(`PostgreSQL ${action} 返回了非法结构`);
    }
    return { total: Number(result.total) || 0, rows: result.rows };
  }

  /**
   * 浏览/点赞排序的列表投影（0004 迁移的 RPC）。计数口径与 getStatsBatch 一致：
   * 单篇 stat key 优先，缺失回落冻结旧全表。返回结构与 listPostsProjection 相同。
   */
  async listPostsByStat(q = {}) {
    const { data, error } = await this.client.rpc(this.postsStatListRpc, {
      p_query: q,
    });
    if (error) throwSdkError('posts.listByStat', error);
    return this.#unwrapRowsPayload(data, this.postsStatListRpc, 'posts.listByStat');
  }

  /**
   * 评论投影查询（0005 迁移的 RPC）：mode = cid | all | recent，
   * 返回 { total, rows: [完整 cmt 文档...] }，排序在 PG 内完成。
   */
  async listCommentsProjection(q = {}) {
    const { data, error } = await this.client.rpc(this.commentsListRpc, {
      p_query: q,
    });
    if (error) throwSdkError('comments.list', error);
    return this.#unwrapRowsPayload(data, this.commentsListRpc, 'comments.list');
  }

  /** 分类/标签投影列表（0006 表），按 order 升序、mid 升序，与 JS 排序口径一致。 */
  async listMetasProjection(type = null) {
    let query = this.client
      .from(this.metasTable)
      .select('data')
      .order('menu_order', { ascending: true })
      .order('mid', { ascending: true });
    if (type) query = query.eq('type', String(type));
    const { data, error } = await query;
    if (error) throwSdkError('metas.list', error);
    return (Array.isArray(data) ? data : []).map((row) => row?.data).filter(Boolean);
  }

  /** 按 slug + 类型查分类/标签；同 slug 多条时取 mid 最小者（对应索引插入顺序）。 */
  async findMetaBySlug(slug, type) {
    const { data, error } = await this.client
      .from(this.metasTable)
      .select('data')
      .eq('slug', String(slug))
      .eq('type', String(type))
      .order('mid', { ascending: true })
      .limit(1)
      .maybeSingle();
    if (error) throwSdkError('metas.findBySlug', error);
    return data?.data ?? null;
  }

  /** 批量读取分类/标签详情，一次 IN 查询替代逐条点查。 */
  async getMetasBatchProjection(mids) {
    const ids = [...new Set((mids || []).map((mid) => Number(mid)).filter(Number.isFinite))];
    if (!ids.length) return [];
    const { data, error } = await this.client
      .from(this.metasTable)
      .select('data')
      .in('mid', ids);
    if (error) throwSdkError('metas.batch', error);
    return (Array.isArray(data) ? data : []).map((row) => row?.data).filter(Boolean);
  }

  /** 用户投影列表（0006 表），按 uid 升序；仅服务后台列表，登录链路仍走 KV 点查。 */
  async listUsersProjection() {
    const { data, error } = await this.client
      .from(this.usersTable)
      .select('data')
      .order('uid', { ascending: true });
    if (error) throwSdkError('users.list', error);
    return (Array.isArray(data) ? data : []).map((row) => row?.data).filter(Boolean);
  }

  async put(key, value) {
    const row = {
      key: String(key),
      value: typeof value === 'string' ? value : String(value),
      updated_at: Date.now(),
    };
    const { error } = await this.client.from(this.table).upsert(row);
    if (error) throwSdkError('put', error);
  }

  /**
   * 批量 upsert。entries 为 [key, 已序列化字符串]。
   * Data API 单次请求是单语句，因此按请求体大小分块；每块本身是一条
   * INSERT ... ON CONFLICT 语句，可显著减少备份恢复时的网络往返。
   */
  async putBatch(entries) {
    if (!entries.length) return;

    const now = Date.now();
    const rows = entries.map(([key, value], index) => ({
      key: String(key),
      value: typeof value === 'string' ? value : String(value),
      updated_at: now + index,
    }));

    const chunks = chunkRowsBySize(rows);
    for (let i = 0; i < chunks.length; i += 1) {
      const chunk = chunks[i];
      let query = this.client.from(this.table).upsert(chunk);
      // 只回传 key，避免大 value 在响应中再传输一遍。
      if (typeof query.select === 'function') query = query.select('key');
      const { error } = await query;
      if (error) {
        throwSdkError(
          `putBatch 第 ${i + 1}/${chunks.length} 块（${chunk[0]?.key} 等 ${chunk.length} 项）`,
          error,
        );
      }
    }
  }

  async delete(key) {
    const { error } = await this.client
      .from(this.table)
      .delete()
      .eq('key', String(key));
    if (error) throwSdkError('delete', error);
  }

  /**
   * 前缀列举。返回结构与 EdgeOne KV / SQLiteBinding 对齐：
   * { keys: [{ key }], complete, cursor }
   *
   * 当前使用 offset 游标。ddblog 的前缀遍历最多数千键，且 KV 包装层按页顺序
   * 拉取；若未来单前缀达到十万级，可再改成最后一个 key 的 keyset 分页。
   */
  async list({ prefix = '', limit = 1000, cursor = null } = {}) {
    const size = Math.max(1, Math.min(1000, Number(limit) || 1000));
    const offset = cursor == null || cursor === '' ? 0 : Math.max(0, Number(cursor) || 0);

    let query = this.client
      .from(this.table)
      .select('key')
      .order('key', { ascending: true })
      .range(offset, offset + size);

    if (prefix) {
      query = query.like('key', `${escapeLikePattern(prefix)}%`);
    }

    const { data, error } = await query;
    if (error) throwSdkError('list', error);

    const rows = Array.isArray(data) ? data : [];
    const complete = rows.length <= size;
    return {
      keys: rows.slice(0, size).map((row) => ({ key: row.key, name: row.key })),
      complete,
      cursor: complete ? null : String(offset + size),
    };
  }

  /** 原子自增；依赖迁移中的 kv_increment() RPC，避免读改写竞争。 */
  async increment(key, by = 1) {
    const { data, error } = await this.client.rpc(this.incrementRpc, {
      p_key: String(key),
      p_delta: Number(by) || 1,
    });
    if (error) throwSdkError('increment', error);

    const scalar = Array.isArray(data) ? data[0]?.[this.incrementRpc] ?? data[0] : data;
    const next = Number(scalar);
    if (!Number.isFinite(next)) {
      throw new Error(`PostgreSQL KV increment 返回了非法数值：${String(scalar)}`);
    }
    return next;
  }
}

/**
 * 解析 PostgreSQL 绑定变量。EdgeOne 默认注入 MY_PG_*，也可通过
 * PG_BINDING_ALIAS=DB / PG 等前缀接入其他绑定名。
 */
export function resolvePostgresConfig(env = {}) {
  const nodeEnv = globalThis.process?.env || {};
  const alias = String(env.PG_BINDING_ALIAS || nodeEnv.PG_BINDING_ALIAS || DEFAULT_ALIAS)
    .replace(/[^A-Z0-9_]/gi, '_')
    .toUpperCase();
  const url = env[`${alias}_URL`] || nodeEnv[`${alias}_URL`];
  const secretKey = env[`${alias}_SECRET_KEY`] || nodeEnv[`${alias}_SECRET_KEY`];
  if (!url || !secretKey) return null;
  return { alias, url, secretKey };
}

/**
 * 从 EdgeOne 注入的环境变量创建 PG KV。
 * 默认绑定前缀为 MY_PG，可通过 PG_BINDING_ALIAS 改成 DB / PG 等。
 */
export async function createPostgresBinding(env = {}) {
  const config = resolvePostgresConfig(env);
  if (!config) return null;

  const sdk = await import('@edgeone/makers-pg');
  const createClient = sdk.createClient || sdk.default?.createClient;
  if (typeof createClient !== 'function') {
    throw new Error('@edgeone/makers-pg 未正确导出 createClient');
  }

  return new PgKvBinding(createClient(config.url, config.secretKey));
}
