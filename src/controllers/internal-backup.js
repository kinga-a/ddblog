/**
 * 内部 Cron 接口 —— POST /internal/backup
 *
 * 外部定时器（腾讯云函数 / Uptime 类定时任务 / NAS cron）每 5–15 分钟调用一次，
 * 服务端按保存的周期判断是否真正备份。鉴权用独立的 INTERNAL_CRON_TOKEN，
 * 不复用管理员 Session / MCP Token / ADMIN_RESET_TOKEN。
 *
 * 响应约定：
 *   401  Token 错误（JSON）
 *   404  未配置 INTERNAL_CRON_TOKEN，接口视为关闭
 *   400  未配置 WebDAV
 *   200  成功或 skipped（disabled/before_time/already_run/retry_backoff/interval_wait/locked）
 *   422  WebDAV / 加密 / 执行失败（中文错误）
 * 路由内部自包 try/catch，避免平台把 5xx 替换成 HTML 错误页。
 */
import { runWebdavBackup } from '../backup-runner.js';

function jsonRes(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

/** 恒定时间比较：先比长度，再逐字符异或累积，避免 === 的短路时序差异 */
function timingSafeEqual(a, b) {
  const x = String(a || '');
  const y = String(b || '');
  if (x.length !== y.length || !x.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i += 1) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}

export async function handleInternalBackup({ db, request, env, url }) {
  try {
    if (request.method !== 'POST') {
      return jsonRes({ ok: false, error: 'method_not_allowed' }, 405);
    }

    const token = String(
      (env && env.INTERNAL_CRON_TOKEN) || globalThis.process?.env?.INTERNAL_CRON_TOKEN || ''
    ).trim();
    if (!token) return jsonRes({ ok: false, error: 'not_configured' }, 404);

    const header = request.headers.get('x-cron-token') || '';
    const auth = request.headers.get('authorization') || '';
    const bearer = /^bearer\s+/i.test(auth) ? auth.replace(/^bearer\s+/i, '').trim() : '';
    // query 兼容通道：可能进入访问日志，文档只推荐 header
    const query = url.searchParams.get('token') || '';
    const provided = header || bearer || query;
    if (!timingSafeEqual(provided, token)) {
      return jsonRes({ ok: false, error: 'unauthorized' }, 401);
    }

    let force = false;
    try {
      const body = await request.json();
      force = !!(body && body.force === true);
    } catch { /* 空 body 视为普通检查 */ }

    const options = await db.getOptions();
    const result = await runWebdavBackup({
      db,
      env,
      meta: {
        title: options.title || '',
        description: options.description || '',
        primaryUrl: `${url.protocol}//${url.host}`,
      },
      reason: force ? 'force' : 'schedule',
      force,
    });

    const { status, ...body } = result;
    return jsonRes(body, result.ok ? 200 : status || 422);
  } catch (e) {
    console.error('[internal-backup]', e?.message || e);
    return jsonRes({ ok: false, error: `内部错误：${String(e?.message || e).slice(0, 120)}` }, 500);
  }
}
