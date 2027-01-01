/**
 * 管理员重置入口（Edge / 本地通用）。
 *
 * 仅当环境变量 ADMIN_RESET_TOKEN 非空时启用；未配置时返回 404，避免暴露入口。
 * 使用方式：
 *   1. 在部署环境设置 ADMIN_RESET_TOKEN=<随机长串>
 *   2. 浏览器打开 /admin/reset，输入 token、用户名与新密码
 *   3. 或 curl -X POST /admin/reset -d 'token=...&name=admin&password=...&password2=...'
 *
 * 安全：常量时间比较 token、同源校验、按 IP 失败限流（5 次 / 15 分钟）、
 * 成功后关闭 2FA、递增会话版本并清理旧会话。
 */
import { resetOrCreateAdmin } from '../auth/reset.js';
import { escapeHtml } from '../render/markdown.js';
import { clearSessionCookie, sameOrigin } from '../auth/session.js';
import { readSecurityConfig, resolveClientIp, shortHash } from '../security.js';
import { scheduleNotification } from '../notifications.js';

const MAX_FAILS = 5;
const FAIL_WINDOW_MS = 15 * 60 * 1000;

function readResetToken(env) {
  return String(env?.ADMIN_RESET_TOKEN || globalThis.process?.env?.ADMIN_RESET_TOKEN || '').trim();
}

function timingSafeEqual(a, b) {
  const left = String(a);
  const right = String(b);
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i += 1) diff |= left.charCodeAt(i) ^ right.charCodeAt(i);
  return diff === 0;
}

function html(title, body, status = 200) {
  return new Response(
    `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#f6f6f7;color:#222;font:14px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}
.card{width:min(420px,92vw);background:#fff;border:1px solid #e8e8ec;border-radius:14px;padding:26px 24px;box-shadow:0 12px 32px -18px rgba(0,0,0,.28)}
h1{margin:0 0 6px;font-size:18px}p.hint{margin:0 0 18px;color:#777;font-size:12.5px}
label{display:block;margin:12px 0 6px;font-weight:600;font-size:13px}
input{width:100%;box-sizing:border-box;padding:9px 11px;border:1px solid #dcdfe6;border-radius:8px;font-size:14px;outline:none}
@media (pointer:coarse),(max-width:760px){input,select,textarea{font-size:16px}}
input:focus{border-color:#5b6ee1;box-shadow:0 0 0 3px rgba(91,110,225,.12)}
button{margin-top:18px;width:100%;padding:10px;border:0;border-radius:8px;background:#5b6ee1;color:#fff;font-size:14px;font-weight:600;cursor:pointer}
.error{margin:0 0 14px;padding:9px 11px;border-radius:8px;background:#fff2f0;color:#c0392b;font-size:13px}
</style></head><body><div class="card"><h1>${escapeHtml(title)}</h1>${body}</div></body></html>`,
    { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } }
  );
}

function formPage(name = 'admin', error = '') {
  return html(
    '管理员重置',
    `${error ? `<p class="error">${escapeHtml(error)}</p>` : ''}
<p class="hint">此入口仅在设置 <code>ADMIN_RESET_TOKEN</code> 环境变量后可用。重置会关闭两步验证并注销该账号的所有旧会话。</p>
<form method="post" action="/admin/reset">
  <label>重置 Token</label><input type="password" name="token" autocomplete="off" required>
  <label>用户名</label><input type="text" name="name" value="${escapeHtml(name)}" required>
  <label>新密码（至少 8 位）</label><input type="password" name="password" minlength="8" autocomplete="new-password" required>
  <label>确认新密码</label><input type="password" name="password2" minlength="8" autocomplete="new-password" required>
  <button type="submit">重置密码</button>
</form>`
  );
}

export async function handleAdminReset(ctx) {
  const { db, request, env } = ctx;
  const expected = readResetToken(env);
  // 未配置 token 时完全不暴露入口
  if (!expected) return new Response('Not Found', { status: 404 });

  if (!sameOrigin(request)) return html('重置失败', '<p class="error">跨站请求已拒绝。</p>', 403);

  const ip = resolveClientIp(request, readSecurityConfig(env)) || 'unknown';
  const failKey = `reset_fail:${shortHash(ip)}`;
  const fail = (await db.kv.getJSON(failKey)) || { count: 0, at: 0 };
  if (Date.now() - Number(fail.at || 0) > FAIL_WINDOW_MS) {
    fail.count = 0;
    fail.at = Date.now();
  }
  if (Number(fail.count) >= MAX_FAILS) {
    return html('重置已锁定', '<p class="error">失败次数过多，请 15 分钟后再试。</p>', 429);
  }

  if (request.method === 'GET') return formPage();
  if (request.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });

  const form = await request.formData();
  const provided = String(form.get('token') || '');
  if (!timingSafeEqual(provided, expected)) {
    fail.count = Number(fail.count || 0) + 1;
    fail.at = Date.now();
    await db.kv.putJSON(failKey, fail);
    return formPage(String(form.get('name') || 'admin'), 'Token 不正确。');
  }

  const name = String(form.get('name') || 'admin').trim() || 'admin';
  const password = String(form.get('password') || '');
  const password2 = String(form.get('password2') || '');
  if (password.length < 8) return formPage(name, '新密码至少 8 位。');
  if (password !== password2) return formPage(name, '两次输入的密码不一致。');

  await resetOrCreateAdmin(db, { name, password });
  await db.kv.delete(failKey);
  // 账号接管级敏感操作：重置成功即通知（默认开启）
  scheduleNotification(ctx, 'emergency_reset', { username: name, ipHash: shortHash(ip) });

  return new Response(null, {
    status: 302,
    headers: {
      Location: '/admin/login?reset=1',
      'Set-Cookie': clearSessionCookie(),
      'Cache-Control': 'no-store',
    },
  });
}