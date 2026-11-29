import { readSecurityConfig, resolveClientIp } from '../../security.js';
import { escapeHtml as esc } from '../../render/markdown.js';

export const LOGIN_MAX_ATTEMPTS = 5;
export const LOGIN_LOCK_MS = 15 * 60 * 1000;
export const LOGIN_WINDOW_MS = 15 * 60 * 1000;
export const CAPTCHA_RATE_WINDOW_MS = 10_000;
export const CAPTCHA_RATE_MAX = 20;
export const CAPTCHA_RATE = new Map();
export const PENDING_TOTP_TTL_MS = 5 * 60 * 1000;
export const LOGIN_USER_MAX_ATTEMPTS = 50;

export function hashKey(raw) {
  let h = 5381;
  for (let i = 0; i < raw.length; i++) h = ((h * 33) ^ raw.charCodeAt(i)) >>> 0;
  return h.toString(16);
}

export function clientIp(request, env) {
  return resolveClientIp(request, readSecurityConfig(env)) || 'unknown';
}

export function loginThrottleKeys(request, name, env) {
  const ip = clientIp(request, env);
  const user = String(name || '').trim().toLowerCase();
  return {
    ip: `login_fail_ip:${hashKey(ip)}`,
    user: `login_fail_user:${hashKey(user)}`,
  };
}

export const throttleExpired = (rec) =>
  !rec || !rec.count || Date.now() - Number(rec.at || 0) > LOGIN_WINDOW_MS;

export async function checkLoginLocked(db, request, name, env) {
  const keys = loginThrottleKeys(request, name, env);
  const [ipRec, userRec] = await Promise.all([
    db.kv.getJSON(keys.ip),
    db.kv.getJSON(keys.user),
  ]);
  try { if (ipRec && throttleExpired(ipRec)) await db.kv.delete(keys.ip); } catch { /* ignore */ }
  try { if (userRec && throttleExpired(userRec)) await db.kv.delete(keys.user); } catch { /* ignore */ }
  const ipCount = throttleExpired(ipRec) ? 0 : Number(ipRec.count) || 0;
  const userCount = throttleExpired(userRec) ? 0 : Number(userRec.count) || 0;
  return {
    locked: ipCount >= LOGIN_MAX_ATTEMPTS || userCount >= LOGIN_USER_MAX_ATTEMPTS,
    keys,
    ipCount,
    userCount,
  };
}

export async function bumpThrottle(db, key) {
  const rec = (await db.kv.getJSON(key)) || { count: 0, at: Date.now() };
  if (throttleExpired(rec)) {
    rec.count = 0;
    rec.at = Date.now();
  }
  rec.count = (Number(rec.count) || 0) + 1;
  rec.at = Date.now();
  await db.kv.putJSON(key, rec);
  return rec.count;
}

export async function recordLoginFailure(db, keys) {
  const [n] = await Promise.all([
    bumpThrottle(db, keys.ip),
    bumpThrottle(db, keys.user),
  ]);
  return n;
}

export async function clearLoginFailures(db, keys) {
  // EdgeOne KV 删除偶发 system_error_111；用写 0 代替删除，失败也不阻断登录
  await Promise.all(Object.values(keys).map(async (key) => {
    try { await db.kv.putJSON(key, { count: 0, at: 0 }); } catch { /* ignore */ }
  }));
}

export function redirect(url, path, query = {}) {
  const target = new URL(path, url);
  for (const [k, v] of Object.entries(query)) target.searchParams.set(k, v);
  return Response.redirect(target.href, 302);
}

export function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

export function flashNotice(ctx) {
  const ok = ctx.url.searchParams.get('ok');
  const err = ctx.url.searchParams.get('err');
  if (ok) return `<div class="msg ok flash-toast" role="status">${esc(ok)}</div>`;
  if (err) return `<div class="msg err flash-toast" role="alert">${esc(err)}</div>`;
  return '';
}

export const MSG = (ctx) => {
  const t = ctx.url.searchParams.get('msg');
  const ok = (text) => `<div class="msg ok flash-toast" role="status">${text}</div>`;
  const err = (text) => `<div class="msg err flash-toast" role="alert">${text}</div>`;
  if (t === 'ok') return ok('操作成功');
  if (t === 'err') return err('操作失败');
  if (t === 'saved') return ok('已保存');
  if (t === 'token') return ok('已生成新令牌');
  if (t === 'slug-invalid') return err('自定义路径无效：只能使用字母、数字、中文、-、_，且不能是纯数字');
  if (t === 'slug-taken') return err('自定义路径已被其他文章使用');
  return '';
};

export const ADMIN_LIST_PAGE_SIZE = 20;
export const ADMIN_COMMENT_PAGE_SIZE = 30;
export const ADMIN_ATTACHMENT_PAGE_SIZE = 200;

export function html(body, init = {}) {
  return new Response(body, {
    ...init,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      ...(init.headers || {}),
    },
  });
}

export function onOffSelect(name, value, label = '') {
  return `<span class="switch"><input type="hidden" name="${name}" value="off"><input type="checkbox" name="${name}" value="on" ${label ? `aria-label="${esc(label)}"` : ''} ${value !== 'off' ? 'checked' : ''}><i class="switch__ui" aria-hidden="true"></i></span>`;
}
