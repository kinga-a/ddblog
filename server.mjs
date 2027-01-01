/**
 * 本地部署服务器 —— SQLite 持久化 + 静态资源 + Edge Function 入口
 *
 *   npm start
 *   node --experimental-sqlite server.mjs [--port 5173] [--host 0.0.0.0]
 *                                        [--db data/blog.sqlite] [--quiet]
 *
 * 与 EdgeOne 的关系：src/main.js 仍是同一个 onRequest 处理器，这里只负责
 *   - 用 SQLite 实现 KV / Blob 存储，替代平台绑定；
 *   - 把 Node 的 http.IncomingMessage 转成标准 Request；
 *   - 提供 /usr/ 静态资源（其余路径全部交给函数处理）。
 * 因此同一份代码既能部署到 EdgeOne（KV + Blob），也能在本地/容器里独立运行。
 */
import http from 'node:http';
import { stat, readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

// 本地已有每请求摘要日志；默认关闭 main.js 的结构化 JSON 日志，避免重复。
// 需要结构化日志时用 `LOG_LEVEL=info npm start`。
process.env.LOG_LEVEL ||= 'off';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
const argv = process.argv.slice(2);

function arg(name, fallback) {
  const i = argv.indexOf(`--${name}`);
  if (i < 0) return fallback;
  const next = argv[i + 1];
  return next && !next.startsWith('--') ? next : 'true';
}

const PORT = Number(process.env.PORT || arg('port', '5173')) || 5173;
const HOST = process.env.HOST || arg('host', '0.0.0.0');
const DB_PATH = resolve(ROOT, process.env.DB_PATH || arg('db', 'data/blog.sqlite'));
const QUIET = argv.includes('--quiet');
const MAX_BODY = Number(process.env.MAX_BODY_BYTES || 25 * 1024 * 1024) || 25 * 1024 * 1024;
// 本地没有边缘函数 1MB 的请求体限制，默认把附件上限放宽到 20MB（仍受 MAX_BODY 约束）
process.env.MAX_UPLOAD_BYTES ||= String(
  Math.max(0, Math.min(MAX_BODY - 1024 * 1024, 20 * 1024 * 1024))
);
const USR_ROOT = resolve(ROOT, 'usr');

let onRequest;
let Database;
let createStorageHandle;
let createRequestStorage;
let isStorageInstalled;
let createNodeSqliteHandle;
let createBackupScheduler;
let internalSchedulerEnabled;
try {
  [
    { default: onRequest },
    { Database },
    { createStorageHandle, createRequestStorage, isStorageInstalled },
    { createNodeSqliteHandle },
    { createBackupScheduler, internalSchedulerEnabled },
  ] = await Promise.all([
    import('./src/main.js'),
    import('./src/db.js'),
    import('./src/storage/factory.js'),
    import('./src/storage/node-sqlite.js'),
    import('./src/backup-scheduler.js'),
  ]);
} catch (e) {
  if (/Cannot find package|ERR_MODULE_NOT_FOUND/.test(String(e?.message || ''))) {
    console.error('✗ 缺少运行依赖，请先执行 `npm install`。\n', e.message);
    process.exit(1);
  }
  throw e;
}

let storage;
try {
  storage = await createStorageHandle(process.env, {
    runtime: 'node',
    sqlitePath: DB_PATH,
    createSqliteHandle: (_env, { sqlitePath }) =>
      createNodeSqliteHandle({ path: sqlitePath }),
  });
} catch (e) {
  console.error(`✗ 存储初始化失败：${e?.message || e}`);
  process.exit(1);
}

const store = {
  close: () => storage.close?.(),
};
let startupState = '未安装，首次访问将进入 /install';

/** 每个请求都新建 Database：KV 包装里的读缓存是请求级的，不能跨请求复用 */
const createDatabase = async () => {
  const { kv, blob, driver } = await createRequestStorage(storage, {
    env: process.env,
  });
  return new Database(kv, blob, driver, {
    postsRelationEnabled: process.env.PG_POSTS_READ !== '0',
    postsListEnabled: process.env.PG_POSTS_LIST !== '0',
    commentsRelationEnabled: process.env.PG_COMMENTS_READ !== '0',
    metasRelationEnabled: process.env.PG_METAS_READ !== '0',
    usersRelationEnabled: process.env.PG_USERS_READ !== '0',
    lookupCacheTtlMs: process.env.PG_LOOKUP_CACHE_TTL_MS === '0'
      ? 0
      : Number(process.env.PG_LOOKUP_CACHE_TTL_MS) || 5000,
  });
};

let installed = null;
try {
  installed = await isStorageInstalled(storage);
  startupState = installed ? '已安装' : startupState;
} catch (e) {
  startupState = `数据库连接失败：${e?.message || e}`;
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.eot': 'application/vnd.ms-fontobject',
  '.otf': 'font/otf',
  '.map': 'application/json',
  '.pdf': 'application/pdf',
  '.mp4': 'video/mp4',
};

/** 只放行仓库 usr/ 下的真实文件，避免源码、数据库与配置被直接下载 */
async function serveStatic(pathname, req, res) {
  let rel;
  try {
    rel = decodeURIComponent(pathname).replace(/^\/+/, '');
  } catch {
    return false;
  }
  if (!rel.startsWith('usr/')) return false;

  // 旧主题静态路径兼容：历史文章/外链仍指向 /usr/themes/joe/*
  const legacyThemePrefix = 'usr/themes/joe/';
  if (rel.startsWith(legacyThemePrefix)) {
    const legacyPath = rel.slice(legacyThemePrefix.length).replace(/(^|\/)joe\./g, (_m, prefix) => `${prefix}5iblog.`);
    res.writeHead(301, {
      Location: `/usr/themes/5iblog/${legacyPath}`,
    });
    res.end();
    return true;
  }

  const abs = resolve(ROOT, rel);
  if (!abs.startsWith(USR_ROOT + sep)) return false;

  try {
    const st = await stat(abs);
    if (!st.isFile()) return false;

    const etag = `W/"${st.size}-${Math.floor(st.mtimeMs)}"`;
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, { ETag: etag });
      res.end();
      return true;
    }

    const ext = extname(abs).toLowerCase();
    // admin.css 不带 hash 且经常调整，给短缓存；其余静态资源 1 小时
    const maxAge = /\/(css\/admin\.css|js\/5iblog\.admin-editor)/.test(rel) ? 300 : 3600;
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': `public, max-age=${maxAge}`,
      ETag: etag,
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'SAMEORIGIN',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    });
    res.end(req.method === 'HEAD' ? undefined : await readFile(abs));
    return true;
  } catch {
    return false;
  }
}

function readBody(req) {
  return new Promise((resolvePromise, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    req.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > MAX_BODY) {
        settled = true;
        const err = new Error('请求体超过大小限制');
        err.status = 413;
        reject(err);
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolvePromise(Buffer.concat(chunks));
    });
    req.on('error', (e) => {
      if (settled) return;
      settled = true;
      reject(e);
    });
  });
}

function sendError(res, status, message) {
  // 5xx 不回显内部错误细节，只写日志，避免泄露路径/键名/依赖版本
  const text = status >= 500 ? 'Internal Server Error' : message;
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end(`${status} ${text}\n`);
}

const server = http.createServer(async (req, res) => {
  const started = Date.now();
  try {
    const parsed = new URL(req.url, `http://${req.headers.host || `${HOST}:${PORT}`}`);
    if (await serveStatic(parsed.pathname, req, res)) return;

    let body;
    try {
      body = await readBody(req);
    } catch (e) {
      sendError(res, e.status || 400, e.message);
      return;
    }

    const headers = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (typeof v === 'string') headers[k] = v;
    }
    // 默认不信任客户端自带的代理头，避免伪造 IP 绕过登录限流/白名单；
    // 仅在 ADMIN_TRUST_PROXY=1（前置代理已覆写）时才保留。
    if (process.env.ADMIN_TRUST_PROXY !== '1') {
      delete headers['x-forwarded-for'];
      delete headers['cf-connecting-ip'];
    }
    // 本机 socket 地址是可信来源，覆盖客户端自带的 X-Real-IP，
    // 供安全模块（评论身份键、后台 IP 白名单）使用。
    headers['x-real-ip'] = String(req.socket.remoteAddress || '').replace(/^::ffff:/i, '');

    const request = new Request(parsed.href, {
      method: req.method,
      headers,
      body: body.length ? body : undefined,
      redirect: 'manual',
    });

    const env = { __database: await createDatabase() };
    const out = await onRequest({ request, env, params: {}, waitUntil() {} });
    const buf = Buffer.from(await out.arrayBuffer());

    // 本地走 HTTP，浏览器会拒收带 Secure 的会话 Cookie
    const setCookies = (out.headers.getSetCookie?.() || []).map((c) =>
      c.replace(/;\s*Secure/gi, '')
    );

    res.statusCode = out.status;
    for (const [k, v] of out.headers) {
      const key = k.toLowerCase();
      if (key === 'set-cookie' || key === 'content-length' || key === 'transfer-encoding') continue;
      res.setHeader(k, v);
    }
    if (setCookies.length) res.setHeader('Set-Cookie', setCookies);
    if (req.method !== 'HEAD') res.setHeader('Content-Length', buf.length);
    res.end(req.method === 'HEAD' ? undefined : buf);
  } catch (e) {
    console.error('[server]', e);
    if (!res.headersSent) sendError(res, 500, e?.message || 'Internal Server Error');
    else res.end();
  } finally {
    if (!QUIET) {
      console.log(`${req.method} ${req.url} → ${res.statusCode} ${Date.now() - started}ms`);
    }
  }
});

let backupScheduler = null;

/**
 * 本地长驻进程内置备份调度：每 60s 唤醒一次，是否真备份由服务端周期/退避/锁决定。
 * 仅在明确“未安装”时不启动；状态读取异常也启动，runner 会安静跳过未配置场景。
 */
function startInternalBackupScheduler() {
  if (backupScheduler) return backupScheduler;
  if (!internalSchedulerEnabled(process.env)) {
    console.log('Backup   内置自动备份调度已关闭（BACKUP_INTERNAL_SCHEDULER=off）');
    return null;
  }

  const fallbackUrl = `http://${HOST === '0.0.0.0' ? '127.0.0.1' : HOST}:${PORT}`;
  backupScheduler = createBackupScheduler({
    dbFactory: () => createDatabase(),
    env: process.env,
    resolveMeta: async (db) => {
      let options = {};
      try {
        options = await db.getOptions();
      } catch { /* 站点选项读取失败时使用默认 meta，不影响调度 */ }
      return {
        title: options.title || '',
        description: options.description || '',
        primaryUrl: process.env.SITE_URL || process.env.PRIMARY_URL || fallbackUrl,
      };
    },
  });
  backupScheduler.start();
  console.log('Backup   内置自动备份调度已启用（每 60s 检查；BACKUP_INTERNAL_SCHEDULER=off 可关闭）');
  return backupScheduler;
}

server.listen(PORT, HOST, () => {
  if (storage.driver === 'postgres') {
    console.log('存储后端 PostgreSQL Data API');
  } else if (storage.driver === 'sqlite') {
    console.log(`SQLite   ${DB_PATH}`);
  } else {
    console.log('存储后端 EdgeOne KV 兼容绑定');
  }
  if (storage.fallbackReason) {
    console.log('注意：PostgreSQL 初始化失败，当前已回退到 KV。');
  }
  console.log(`本地服务 http://${HOST === '0.0.0.0' ? '127.0.0.1' : HOST}:${PORT}  (${startupState})`);

  if (installed !== false) startInternalBackupScheduler();
});

function shutdown(signal) {
  console.log(`\n收到 ${signal}，正在关闭…`);
  backupScheduler?.stop();
  server.close(() => {
    store.close();
    process.exit(0);
  });
  server.closeAllConnections?.();
  setTimeout(() => {
    store.close();
    process.exit(0);
  }, 3000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('uncaughtException', (e) => {
  console.error('[server] uncaughtException', e);
  shutdown('uncaughtException');
});