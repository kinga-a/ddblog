/**
 * 临时诊断接口：在 Edge 运行时内测量到各 PG 绑定 Data API 的往返延迟。
 *
 * 路由：GET /api/pg-ping（Bearer LOG_SINK_TOKEN 或 ?token=）
 * 同时探测所有 *_PG*_URL + *_SECRET_KEY 绑定（如 MY_PG / MY_PG_2）。
 * 只发最轻量的 REST 请求；目标库缺表时错误响应同样包含完整网络往返。
 * 诊断结束后应删除本文件及 main.js 中的挂载。
 */

function envValue(env, key) {
  return env?.[key] ?? globalThis.process?.env?.[key] ?? '';
}

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

function stats(samples) {
  if (!samples.length) return null;
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = samples.reduce((acc, v) => acc + v, 0);
  const round = (v) => Math.round(v * 10) / 10;
  return {
    count: samples.length,
    min: round(sorted[0]),
    avg: round(sum / samples.length),
    max: round(sorted[sorted.length - 1]),
    samples: samples.map(round),
  };
}

async function once(base, key) {
  const endpoint = `${base}/rest/v1/kv?select=key&limit=1`;
  const started = performance.now();
  let status = 0;
  let code = '';
  let message = '';
  try {
    const res = await fetch(endpoint, {
      method: 'GET',
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        Accept: 'application/json',
      },
      cache: 'no-store',
    });
    status = res.status;
    const text = await res.text();
    if (!res.ok) {
      try {
        const parsed = JSON.parse(text);
        code = String(parsed.code || parsed.error?.code || `HTTP_${status}`).slice(0, 60);
        message = String(parsed.message || parsed.error?.message || text).slice(0, 160);
      } catch {
        code = `HTTP_${status}`;
        message = text.slice(0, 160);
      }
    }
  } catch (error) {
    message = String(error?.message || error).slice(0, 160);
    code = 'FETCH_FAILED';
  }
  return { ms: Math.max(0, performance.now() - started), status, code, message };
}

async function pingPrefix(prefix, rawUrl, key, n) {
  let host = '';
  let base = String(rawUrl || '').trim().replace(/\/rest\/v1$/i, '').replace(/\/+$/, '');
  try {
    host = new URL(base).host;
  } catch {
    host = 'invalid-url';
  }

  // 预热一次，避免连接建立/冷启动全部计入首个样本
  await once(base, key);

  const samples = [];
  let last = null;
  for (let i = 0; i < n; i += 1) {
    last = await once(base, key);
    samples.push(last.ms);
  }

  return {
    prefix,
    host,
    // 200=kv 表存在且可查；404/42P01 等=链路通但库未初始化，延迟仍有效
    lastStatus: last?.status || 0,
    lastCode: last?.code || '',
    lastMessage: last?.message || '',
    timing: stats(samples),
  };
}

export async function handlePgPing(request, env) {
  const url = new URL(request.url);
  if (url.pathname !== '/api/pg-ping') return null;

  if (request.method !== 'GET') {
    return json({ error: 'method not allowed' }, 405);
  }

  const expected = envValue(env, 'LOG_SINK_TOKEN');
  if (!expected) return json({ error: 'LOG_SINK_TOKEN is not configured' }, 503);

  const headerToken = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  const queryToken = url.searchParams.get('token') || '';
  if (!safeEqual(headerToken || queryToken, expected)) {
    return json({ error: 'unauthorized' }, 401);
  }

  const n = Math.min(10, Math.max(1, Number.parseInt(url.searchParams.get('n') || '5', 10) || 5));

  const merged = { ...(globalThis.process?.env || {}), ...(env || {}) };
  const prefixes = [...new Set(
    Object.keys(merged)
      .filter((name) => /^[A-Z0-9_]*PG[A-Z0-9_]*_URL$/.test(name))
      .map((name) => name.slice(0, -4))
      .filter((prefix) => merged[`${prefix}_URL`] && merged[`${prefix}_SECRET_KEY`])
  )].sort();

  if (!prefixes.length) {
    return json({ error: 'no PG bindings with SECRET_KEY found' }, 503);
  }

  const targets = await Promise.all(
    prefixes.map((prefix) =>
      pingPrefix(prefix, merged[`${prefix}_URL`], merged[`${prefix}_SECRET_KEY`], n)
    )
  );

  return json({
    ts: new Date().toISOString(),
    runtime: 'edge',
    note: 'error status codes still represent a complete Data API round trip',
    targets,
  });
}
