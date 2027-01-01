/**
 * 消息通知：事件配置、渠道发送与非阻塞调度。
 *
 * 设计边界：
 * - 默认关闭；只有管理员显式启用并配置渠道后才会外发请求。
 * - 通知失败只记录/吞掉异常，不影响评论、登录、发文等主流程。
 * - Payload 只携带通知所需的最小字段，不发送密码、Cookie、Token 等凭据。
 * - Webhook 使用 HMAC-SHA256 签名；URL 复用安全模块的 SSRF 校验。
 */
import { assertSafeRemoteUrl } from './security.js';

export const NOTIFY_CONFIG_KEY = 'notify:config';
export const NOTIFY_TIMEOUT_MS = 3000;
export const NOTIFY_TEST_TIMEOUT_MS = 5000;
export const NOTIFY_CHANNEL_LIMIT = 10;

export const NOTIFY_GROUPS = Object.freeze([
  { key: 'content', label: '内容与评论', icon: 'fa-file-text' },
  { key: 'security', label: '安全与登录', icon: 'fa-shield' },
  { key: 'backup', label: '备份', icon: 'fa-cloud-upload' },
]);

export const NOTIFY_EVENTS = Object.freeze([
  {
    key: 'comment_pending',
    label: '待审评论',
    description: '访客评论进入审核队列时通知。管理员和文章作者的评论不触发。',
    group: 'content',
  },
  {
    key: 'new_comment',
    label: '新评论 / 留言',
    description: '开启自动通过（或留言本便签墙）时，访客评论/留言直接发布即通知。管理员与作者本人不触发。默认关闭。',
    group: 'content',
  },
  {
    key: 'content_published',
    label: '内容发布',
    description: '文章或页面首次发布、从隐藏恢复为公开时通知；普通编辑保存不触发。',
    group: 'content',
  },
  {
    key: 'content_unpublished',
    label: '内容下架',
    description: '已公开的文章或页面被切换为隐藏状态时通知。',
    group: 'content',
  },
  {
    key: 'content_deleted',
    label: '内容删除',
    description: '文章或页面被移入回收站时通知。',
    group: 'content',
  },
  {
    key: 'auth_locked',
    label: '登录保护',
    description: '同一 IP 连续登录失败并触发临时锁定时通知。',
    group: 'security',
  },
  {
    key: 'security_changed',
    label: '安全设置变更',
    description: '密码、两步验证或 MCP 令牌发生新增、删除、重置等变更时通知。',
    group: 'security',
  },
  {
    key: 'emergency_reset',
    label: '应急密码重置',
    description: '通过 /admin/reset（ADMIN_RESET_TOKEN）重置管理员密码、关闭两步验证时通知。账号接管级敏感操作，默认开启。',
    group: 'security',
  },
  {
    key: 'login_success',
    label: '登录成功',
    description: '每次后台登录成功时通知。单管理员站点较吵，默认关闭。',
    group: 'security',
  },
  {
    key: 'comment_abuse',
    label: '评论异常拦截',
    description: '蜜罐命中、重复评论或评论限流被拦截时通知。机器人可能频繁触发，默认关闭。',
    group: 'security',
  },
  {
    key: 'backup_success',
    label: '备份成功',
    description: 'WebDAV 自动备份或手动备份成功完成时通知。默认关闭，避免每天打扰。',
    group: 'backup',
  },
  {
    key: 'backup_failed',
    label: '备份失败',
    description: 'WebDAV 备份执行失败（上传超时、网络中断、加密出错等）时通知。默认开启。',
    group: 'backup',
  },
  {
    key: 'backup_restore',
    label: '备份恢复',
    description: '从文件或 WebDAV 恢复备份、改写站点数据时通知。默认开启。',
    group: 'backup',
  },
  {
    key: 'webdav_config_changed',
    label: 'WebDAV 配置变更',
    description: '保存 WebDAV 备份配置（地址、目录、凭据、计划）时通知。默认关闭。',
    group: 'backup',
  },
]);

const EVENT_KEYS = new Set(NOTIFY_EVENTS.map((item) => item.key));

export function defaultNotificationConfig() {
  return {
    version: 1,
    enabled: false,
    events: Object.fromEntries(NOTIFY_EVENTS.map((item) => [item.key, ['comment_pending', 'auth_locked', 'security_changed', 'content_published', 'backup_failed', 'emergency_reset', 'backup_restore'].includes(item.key)])),
    channels: [],
  };
}

function boundedText(value, max = 500) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function normalizeChannel(raw = {}) {
  const type = raw.type === 'bark' ? 'bark' : 'webhook';
  const id = boundedText(raw.id, 64) || `notify_${randomId()}`;
  const base = {
    id,
    type,
    name: boundedText(raw.name, 40) || (type === 'bark' ? 'Bark' : 'Webhook'),
    enabled: raw.enabled !== false,
    createdAt: Number(raw.createdAt) || Math.floor(Date.now() / 1000),
  };
  if (type === 'bark') {
    return {
      ...base,
      server: boundedText(raw.server, 300).replace(/\/+$/, ''),
      deviceKey: boundedText(raw.deviceKey, 300),
    };
  }
  return {
    ...base,
    url: boundedText(raw.url, 500),
    secret: String(raw.secret ?? '').slice(0, 300),
  };
}

export function normalizeNotificationConfig(raw = {}) {
  const defaults = defaultNotificationConfig();
  const rawEvents = raw.events && typeof raw.events === 'object' ? raw.events : {};
  const events = {};
  for (const item of NOTIFY_EVENTS) {
    events[item.key] = typeof rawEvents[item.key] === 'boolean'
      ? rawEvents[item.key]
      : defaults.events[item.key];
  }
  const channels = Array.isArray(raw.channels)
    ? raw.channels.slice(0, NOTIFY_CHANNEL_LIMIT).map(normalizeChannel)
    : [];
  return {
    version: 1,
    enabled: raw.enabled === true,
    events,
    channels,
  };
}

export async function loadNotificationConfig(db) {
  try {
    return normalizeNotificationConfig(await db.getOption(NOTIFY_CONFIG_KEY));
  } catch {
    return defaultNotificationConfig();
  }
}

export async function saveNotificationConfig(db, config) {
  const normalized = normalizeNotificationConfig(config);
  await db.setOption(NOTIFY_CONFIG_KEY, normalized);
  return normalized;
}

export function randomId() {
  try {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 16);
  } catch { /* fall through */ }
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

export function validateNotificationUrl(value, label, env) {
  const allowPrivate = env?.NOTIFY_ALLOW_PRIVATE === '1' || globalThis.process?.env?.NOTIFY_ALLOW_PRIVATE === '1';
  return assertSafeRemoteUrl(value, {
    allowHttp: true,
    // 管理员明确配置的是自建内网通知服务时，可通过环境变量放行普通私网地址；
    // 回环、链路本地和云元数据地址仍由安全模块拦截。
    allowPrivate,
    label,
  });
}

function safeUrl(value, label, env) {
  return validateNotificationUrl(value, label, env);
}

function contentUrl(payload = {}, siteUrl = '') {
  if (!payload.cid) return '';
  if (payload.url) return String(payload.url);
  if (!siteUrl) return '';
  const base = String(siteUrl).replace(/\/+$/, '');
  if (payload.type === 'page' && payload.slug) return `${base}/${encodeURIComponent(payload.slug)}/`;
  return `${base}/archives/${payload.cid}/`;
}

/**
 * 将事件转成稳定的标题/正文/结构化数据。调用方应只传入可通知字段。
 */
export function buildNotificationMessage(event, payload = {}, options = {}) {
  const siteName = boundedText(options.siteName || '我的博客', 80);
  const link = payload.url || contentUrl(payload, options.siteUrl);
  const data = { ...payload };
  for (const key of ['mail', 'email', 'password', 'passwordHash', 'token', 'secret', 'cookie', 'ip', 'agent', 'text']) {
    delete data[key];
  }
  if (link) data.url = link;

  let title = '';
  let body = '';

  switch (event) {
    case 'comment_pending': {
      const author = boundedText(payload.author || '访客', 60);
      const target = payload.postTitle ? `《${boundedText(payload.postTitle, 120)}》` : `内容 #${payload.cid || ''}`;
      const excerpt = boundedText(payload.excerpt || '', 300);
      title = '新评论待审核';
      body = `${author} 在 ${target} 的评论需要审核：${excerpt}`;
      break;
    }
    case 'auth_locked': {
      title = '后台登录触发保护';
      body = `账号 ${boundedText(payload.username || '未知', 80)} 连续登录失败，来源指纹 ${boundedText(payload.ipHash || 'unknown', 32)}，已临时限制尝试。`;
      break;
    }
    case 'security_changed': {
      title = '安全设置已变更';
      body = `变更项目：${boundedText(payload.item || '安全配置', 120)}。如非本人操作，请立即检查账号与令牌。`;
      break;
    }
    case 'content_published': {
      title = '内容已发布';
      body = `${payload.type === 'page' ? '页面' : '文章'}《${boundedText(payload.title || payload.cid || '', 160)}》已发布。`;
      break;
    }
    case 'content_unpublished': {
      title = '内容已下架';
      body = `${payload.type === 'page' ? '页面' : '文章'}《${boundedText(payload.title || payload.cid || '', 160)}》已切换为隐藏。`;
      break;
    }
    case 'content_deleted': {
      title = '内容进入回收站';
      body = `${payload.type === 'page' ? '页面' : payload.type === 'comment' ? '评论' : '文章'}《${boundedText(payload.title || payload.id || '', 160)}》已被删除。`;
      break;
    }
    case 'backup_success': {
      const manual = payload.trigger === 'manual' || payload.trigger === 'force';
      const file = boundedText(payload.fileName || '', 160);
      title = '备份成功';
      body = `WebDAV ${manual ? '手动' : '自动'}备份已完成${file ? `：${file}` : ''}。`;
      break;
    }
    case 'backup_failed': {
      const manual = payload.trigger === 'manual' || payload.trigger === 'force';
      const err = boundedText(payload.error || '未知错误', 300);
      title = '备份失败';
      body = `WebDAV ${manual ? '手动' : '自动'}备份失败：${err}。${manual ? '请检查 WebDAV 配置或网络后重试。' : '系统会按退避策略自动重试，请留意后续结果。'}`;
      break;
    }
    case 'new_comment': {
      const author = boundedText(payload.author || '访客', 60);
      const target = payload.postTitle ? `《${boundedText(payload.postTitle, 120)}》` : `内容 #${payload.cid || ''}`;
      const excerpt = boundedText(payload.excerpt || '', 300);
      const isWall = payload.guestbook === true;
      title = isWall ? '新留言' : '新评论';
      body = `${author} 在 ${target} ${isWall ? '留言' : '评论'}：${excerpt}`;
      break;
    }
    case 'comment_abuse': {
      const kindMap = { honeypot: '蜜罐命中', duplicate: '重复评论', rate: '评论限流' };
      const kind = kindMap[payload.kind] || '异常提交';
      const target = payload.postTitle ? `《${boundedText(payload.postTitle, 120)}》` : `内容 #${payload.cid || ''}`;
      title = '评论异常拦截';
      body = `${target} 触发${kind}，已拦截。如频繁出现可检查防垃圾评论配置。`;
      break;
    }
    case 'emergency_reset': {
      title = '应急密码重置';
      body = `账号 ${boundedText(payload.username || 'admin', 80)} 通过应急入口重置了密码并关闭两步验证，来源指纹 ${boundedText(payload.ipHash || 'unknown', 32)}。如非本人操作，请立即检查 ADMIN_RESET_TOKEN 与账号安全。`;
      break;
    }
    case 'login_success': {
      title = '后台登录成功';
      body = `账号 ${boundedText(payload.username || '未知', 80)} 登录成功，来源指纹 ${boundedText(payload.ipHash || 'unknown', 32)}。`;
      break;
    }
    case 'backup_restore': {
      const source = boundedText(payload.source || '备份', 40);
      const mode = payload.mode === 'replace' ? '覆盖' : '合并';
      const written = Number(payload.written) || 0;
      title = '备份恢复';
      body = `已从${source}以${mode}方式恢复 ${written} 项数据。如非本人操作，请立即检查站点。`;
      break;
    }
    case 'webdav_config_changed': {
      const host = boundedText(payload.host || '', 120);
      const dir = boundedText(payload.dir || '', 120);
      title = 'WebDAV 配置变更';
      body = `WebDAV 备份配置已保存${host ? `：${host}` : ''}${dir ? `，目录 ${dir}` : ''}。`;
      break;
    }
    case 'test': {
      title = '消息通知测试';
      body = `如果你收到这条消息，说明 ${siteName} 的通知渠道配置可用。`;
      break;
    }
    default: {
      title = boundedText(payload.title || '站点通知', 120);
      body = boundedText(payload.body || '', 500);
    }
  }

  return {
    title: boundedText(title, 120),
    body: boundedText(body, 1000),
    data,
  };
}

async function hmacSignature(secret, timestamp, rawBody) {
  if (!secret) return '';
  const enc = new TextEncoder();
  const key = await globalThis.crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const digest = await globalThis.crypto.subtle.sign(
    'HMAC',
    key,
    enc.encode(`${timestamp}.${rawBody}`)
  );
  const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  return `sha256=${hex}`;
}

async function fetchWithTimeout(fetchImpl, url, init, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function sendWebhook(channel, event, message, { env, fetchImpl, timeoutMs }) {
  const url = safeUrl(channel.url, 'Webhook 地址', env);
  const timestamp = Math.floor(Date.now() / 1000);
  const rawBody = JSON.stringify({
    id: `evt_${randomId()}`,
    event,
    title: message.title,
    body: message.body,
    data: message.data,
    createdAt: new Date().toISOString(),
  });
  const signature = await hmacSignature(channel.secret, timestamp, rawBody);
  const headers = {
    'Content-Type': 'application/json',
    'User-Agent': 'ddblog-notify/1.0',
    'X-Ddblog-Event': event,
    'X-Ddblog-Timestamp': String(timestamp),
  };
  if (signature) headers['X-Ddblog-Signature'] = signature;
  const res = await fetchWithTimeout(fetchImpl, url.href, { method: 'POST', headers, body: rawBody }, timeoutMs);
  if (!res.ok) throw new Error(`Webhook 返回 HTTP ${res.status}`);
  return { ok: true, status: res.status };
}

async function sendBark(channel, event, message, { env, fetchImpl, timeoutMs }) {
  if (!channel.deviceKey) throw new Error('缺少 Bark Device Key');
  const server = safeUrl(channel.server || 'https://api.day.app', 'Bark 服务地址', env);
  const endpoint = new URL('push', `${server.href.replace(/\/?$/, '/')}`);
  const res = await fetchWithTimeout(fetchImpl, endpoint.href, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      device_key: channel.deviceKey,
      title: message.title,
      body: message.body,
      group: 'ddblog',
      payload: message.data?.url ? { url: message.data.url } : undefined,
    }),
  }, timeoutMs);
  if (!res.ok) throw new Error(`Bark 返回 HTTP ${res.status}`);
  let result = null;
  try { result = await res.json(); } catch { /* 部分服务只返回文本 */ }
  if (result && result.code !== undefined && result.code !== 200) {
    throw new Error(result.message || `Bark 返回 code ${result.code}`);
  }
  return { ok: true, status: res.status };
}

export async function sendToChannel(channel, event, message, options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== 'function') throw new Error('当前运行环境不支持 fetch');
  const timeoutMs = options.timeoutMs || NOTIFY_TIMEOUT_MS;
  if (channel.type === 'bark') return sendBark(channel, event, message, { ...options, fetchImpl, timeoutMs });
  return sendWebhook(channel, event, message, { ...options, fetchImpl, timeoutMs });
}

/**
 * 按配置发送事件。任何渠道失败都不会向外抛错，避免影响主业务。
 * 返回每个渠道的结果，主要供测试和管理页“测试发送”使用。
 */
export async function dispatchNotification(db, event, payload = {}, options = {}) {
  const config = options.config || await loadNotificationConfig(db);
  if (event !== 'test') {
    if (!config.enabled || !EVENT_KEYS.has(event) || config.events[event] !== true) {
      return { skipped: true, results: [] };
    }
  }
  const channels = config.channels.filter((channel) => channel.enabled !== false);
  if (!channels.length) return { skipped: true, reason: 'no-channel', results: [] };

  const message = buildNotificationMessage(event, payload, options);
  const results = await Promise.allSettled(
    channels.map(async (channel) => {
      try {
        const result = await sendToChannel(channel, event, message, options);
        return { id: channel.id, name: channel.name, ok: true, ...result };
      } catch (error) {
        return {
          id: channel.id,
          name: channel.name,
          ok: false,
          error: boundedText(error?.message || '发送失败', 160),
        };
      }
    })
  );
  return {
    skipped: false,
    results: results.map((item) => item.status === 'fulfilled' ? item.value : { ok: false, error: '发送失败' }),
  };
}

const scheduledTasks = new Set();

/**
 * 在请求结束后尽力发送。EdgeOne 可通过 ctx.waitUntil 延长函数生命周期；
 * 普通 Node 进程则由模块内任务集合兜底，测试可调用 flushNotificationTasks。
 */
export function scheduleNotification(ctx, event, payload = {}) {
  if (!ctx?.db || event === 'test') return;
  const task = Promise.resolve()
    .then(() => dispatchNotification(ctx.db, event, payload, {
      env: ctx.env,
      siteUrl: ctx.siteUrl,
      siteName: ctx.options?.title,
    }))
    .catch(() => { /* 通知失败不影响主流程 */ });
  scheduledTasks.add(task);
  task.finally(() => scheduledTasks.delete(task));
  try {
    if (typeof ctx.waitUntil === 'function') ctx.waitUntil(task);
  } catch { /* waitUntil 不可用时忽略 */ }
}

export async function flushNotificationTasks() {
  await Promise.allSettled([...scheduledTasks]);
}
