import { CONFIG } from '../../config.js';
import { escapeHtml as esc } from '../../render/markdown.js';
import { createCaptcha, verifyCaptcha, CAPTCHA_AFTER_FAILURES } from '../../auth/captcha.js';
import { verifyPassword } from '../../auth/password.js';
import { sessionCookie } from '../../auth/session.js';
import { verifyTotpCounter } from '../../auth/totp.js';
import { checkLoginLocked, recordLoginFailure, clearLoginFailures, clientIp, LOGIN_MAX_ATTEMPTS, LOGIN_LOCK_MS, PENDING_TOTP_TTL_MS } from './shared.js';
import { shortHash } from '../../security.js';
import { scheduleNotification } from '../../notifications.js';
import { ADMIN_CSS_VERSION } from './layout.js';

export async function loginSuccess(db, user, ctx = null) {
  const token = await db.createSession(user.uid, CONFIG.SESSION_TTL);
  try { await db.updateUser(user.uid, { logged: Math.floor(Date.now() / 1000) }); } catch { /* 记录登录时间失败不阻断登录 */ }
  // 登录成功通知（默认关闭，按需开启）；ctx 缺失时静默跳过
  if (ctx) {
    scheduleNotification(ctx, 'login_success', {
      username: user.name,
      ipHash: shortHash(clientIp(ctx.request, ctx.env)),
    });
  }
  return new Response(null, {
    status: 302,
    headers: { Location: '/admin', 'Set-Cookie': sessionCookie(token) },
  });
}

export function loginPage(ctx, { error = '', totp = false, pendingToken = '', name = '', captcha = null } = {}) {
  const html = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
  <title>登录 - ${esc(ctx.options.title)}</title>
  <link rel="stylesheet" href="/usr/themes/5iblog/assets/css/admin.css?v=${ADMIN_CSS_VERSION}">
  <link rel="icon" href="${esc(ctx.options.blog?.JFavicon || '/usr/themes/5iblog/assets/img/favicon.ico')}">
  <meta name="color-scheme" content="light dark">
  <script>(function(){try{var t=localStorage.getItem('admin-theme');var d=window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches;document.documentElement.setAttribute('data-admin-theme', t || (d?'dark':'light'));}catch(e){}})();</script>
</head><body class="auth">
  <div class="card">
    <h1>${esc(ctx.options.title)}</h1>
    ${error ? `<div class="err">${esc(error)}</div>` : ''}
    ${totp ? `<form method="post" action="/admin/login">
      <input type="hidden" name="pending" value="${esc(pendingToken)}">
      <div class="item"><label for="login-totp">两步验证码（TOTP）</label>
      <input id="login-totp" type="text" name="totp" placeholder="6 位动态码" autocomplete="one-time-code" autofocus required pattern="\\d{6}"></div>
      <button type="submit" name="step" value="totp">验证</button>
    </form>` : `<form method="post" action="/admin/login">
      <div class="item"><label for="login-name">用户名</label><input id="login-name" type="text" name="name" value="${esc(name)}" required autofocus></div>
      <div class="item"><label for="login-password">密码</label><input id="login-password" type="password" name="password" required></div>
      ${captcha ? `<div class="item captcha-item">
        <label for="login-captcha">验证码</label>
        <div class="captcha-row"><span class="captcha-visual">${captcha.svg}</span><button type="button" class="captcha-refresh" data-captcha-refresh>换一张</button></div>
        <input id="login-captcha" type="text" name="captcha" autocomplete="off" maxlength="4" required placeholder="输入图中 4 位字符">
        <input type="hidden" name="captcha_token" value="${esc(captcha.token)}">
      </div>` : ''}
      <button type="submit" name="step" value="password">登录</button>
    </form>`}
    <div class="tip">5iblog · 安全登录</div>
  </div>
  <script>(function(){var btn=document.querySelector('[data-captcha-refresh]');if(!btn)return;btn.addEventListener('click',function(){btn.disabled=true;fetch('/admin/captcha',{headers:{'Accept':'application/json'},cache:'no-store'}).then(function(r){return r.json();}).then(function(j){if(!j||j.ok===0)throw new Error((j&&j.msg)||'刷新失败');var box=document.querySelector('.captcha-visual');if(box)box.innerHTML=j.svg;var t=document.querySelector('input[name="captcha_token"]');if(t)t.value=j.token;var i=document.querySelector('input[name="captcha"]');if(i){i.value='';i.focus();}}).catch(function(){btn.textContent='稍后再试';setTimeout(function(){btn.textContent='换一张';},1500);}).finally(function(){btn.disabled=false;});});})();</script>
</body></html>`;
  return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
}

export async function doLogin(ctx) {
  const form = await ctx.request.formData();
  if (form.get('step') === 'totp') return completeTotpLogin(ctx, form);
  return startPasswordLogin(ctx, form);
}

export async function completeTotpLogin(ctx, form) {
  const { db } = ctx;
  const pending = String(form.get('pending') || '');
  const code = String(form.get('totp') || '');
  const p = await db.kv.getJSON(`pending:${pending}`);
  if (!p || p.exp < Date.now()) return loginPage(ctx, { error: '会话已过期，请重新登录' });
  const user = await db.getUser(p.uid);
  if (!user || !user.totpEnabled) return loginPage(ctx, { error: '两步验证未启用' });

  const failKey = `totp_fail:${pending}`;
  const failRec = (await db.kv.getJSON(failKey)) || { count: 0, at: Date.now() };
  if ((Number(failRec.count) || 0) >= 5) {
    await db.kv.delete(`pending:${pending}`);
    return loginPage(ctx, { error: '动态码错误次数过多，请重新登录' });
  }

  const matched = await verifyTotpCounter(user.totpSecret, code);
  if (matched === null) {
    failRec.count = (Number(failRec.count) || 0) + 1;
    failRec.at = Date.now();
    await db.kv.putJSON(failKey, failRec);
    const left = Math.max(0, 5 - failRec.count);
    return loginPage(ctx, {
      error: `验证码错误，请重试${left > 0 ? `（还可尝试 ${left} 次）` : ''}`,
      totp: true,
      pendingToken: pending,
    });
  }

  // 同一时间步只能成功登录一次，防止截获的动态码在窗口期内重放
  const usedKey = `totp_used:${user.uid}`;
  const lastUsed = Number(await db.kv.getJSON(usedKey)) || 0;
  // 拒绝比上次成功更早的时间步（旧码重放）；同一 30 秒窗口内允许重复登录
  if (matched < lastUsed) {
    return loginPage(ctx, {
      error: '该动态码已过期，请使用最新验证码',
      totp: true,
      pendingToken: pending,
    });
  }
  if (matched > lastUsed) await db.kv.putJSON(usedKey, matched);
  await db.kv.delete(`pending:${pending}`);
  await db.kv.delete(failKey);
  return loginSuccess(db, user, ctx);
}

export async function startPasswordLogin(ctx, form) {
  const { db, request, env } = ctx;
  const name = String(form.get('name') || '').trim();
  const password = String(form.get('password') || '');

  // 限流检查：失败过多时拒绝本次尝试
  const throttle = await checkLoginLocked(db, request, name, env);
  if (throttle.locked) {
    const mins = Math.ceil(LOGIN_LOCK_MS / 60000);
    return loginPage(ctx, { error: `尝试次数过多，请 ${mins} 分钟后再试`, name });
  }

  // 连续失败达到阈值后，先过图形验证码，再校验密码
  const needCaptcha =
    throttle.ipCount >= CAPTCHA_AFTER_FAILURES || throttle.userCount >= CAPTCHA_AFTER_FAILURES;
  if (needCaptcha) {
    const token = String(form.get('captcha_token') || '');
    const input = String(form.get('captcha') || '');
    if (!(await verifyCaptcha(env, db, token, input))) {
      return loginPage(ctx, {
        error: '验证码错误，请重新输入',
        name,
        captcha: await createCaptcha(env, db),
      });
    }
  }

  const user = (await db.getUserByName(name)) || (await db.getUserByMail(name));
  if (!user || !(await verifyPassword(password, user.passwordHash))) {
    const n = await recordLoginFailure(db, throttle.keys);
    if (n >= LOGIN_MAX_ATTEMPTS) {
      scheduleNotification(ctx, 'auth_locked', {
        username: name,
        ipHash: shortHash(clientIp(request, env)),
        attempts: n,
      });
    }
    const left = Math.max(0, LOGIN_MAX_ATTEMPTS - n);
    const extra = left > 0 ? `（还可尝试 ${left} 次）` : '';
    const captcha = n >= CAPTCHA_AFTER_FAILURES ? await createCaptcha(env, db) : null;
    return loginPage(ctx, { error: `用户名或密码错误${extra}`, name, captcha });
  }
  // 登录成功，清除失败计数
  await clearLoginFailures(db, throttle.keys);
  // EdgeOne Functions CPU 上限 200ms：登录请求内不再同步重哈希升级密码（二次 PBKDF2 会导致 500）。
  // 改密码/后台设置时会用当前迭代数重新哈希，登录只做一次 verify。
  if (user.totpEnabled && user.totpSecret) {
    // 进入 TOTP 二次验证
    const { randomHex } = await import('../../auth/password.js');
    const pending = randomHex(24);
    await db.kv.putJSON(`pending:${pending}`, { uid: user.uid, exp: Date.now() + PENDING_TOTP_TTL_MS });
    return loginPage(ctx, { totp: true, pendingToken: pending });
  }
  return loginSuccess(db, user, ctx);
}
