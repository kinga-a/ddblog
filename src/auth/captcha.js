/**
 * 登录图形验证码 —— 无状态 SVG 验证码
 *
 * token 结构：过期时间.nonce.异或密文.HMAC 签名
 * 答案不落 KV，服务端用 CAPTCHA_SECRET（或库内 captcha_secret）验签并解出答案。
 * 这样不依赖 KV 强一致，EdgeOne 边缘环境也能在几毫秒内完成校验。
 */
import { randomHex } from './password.js';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CAPTCHA_TTL_MS = 5 * 60 * 1000;
const encoder = new TextEncoder();

/** 密码连续失败达到该次数后，登录页开始要求图形验证码 */
export const CAPTCHA_AFTER_FAILURES = 3;

function b64url(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64urlDecode(str) {
  const s = str.replace(/-/g, '+').replace(/_/g, '/');
  const pad = s.length % 4 ? '='.repeat(4 - (s.length % 4)) : '';
  const bin = atob(s + pad);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

function timingSafeEqualStr(a, b) {
  const x = encoder.encode(String(a));
  const y = encoder.encode(String(b));
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

async function hmac(secret, data) {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(data)));
}

async function getSecret(env, db) {
  const fromEnv = env?.CAPTCHA_SECRET || env?.SESSION_SECRET;
  if (fromEnv) return String(fromEnv);
  let secret = await db.getOption('captcha_secret');
  if (!secret) {
    secret = randomHex(32);
    await db.setOption('captcha_secret', secret);
  }
  return String(secret);
}

function hashSeed(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return function random() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function renderSvg(answer, nonce) {
  const rnd = mulberry32(hashSeed(nonce));
  const chars = [...answer]
    .map((ch, i) => {
      const x = 18 + i * 25 + rnd() * 5;
      const y = 27 + rnd() * 7;
      const rot = -14 + rnd() * 28;
      const size = 21 + rnd() * 5;
      return `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" transform="rotate(${rot.toFixed(1)} ${x.toFixed(1)} ${y.toFixed(1)})" font-family="Menlo,Consolas,monospace" font-size="${size.toFixed(1)}" font-weight="700" fill="#409eff">${ch}</text>`;
    })
    .join('');
  const lines = Array.from({ length: 3 }, () => {
    const x1 = rnd() * 120;
    const y1 = rnd() * 40;
    const x2 = rnd() * 120;
    const y2 = rnd() * 40;
    return `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="#9aa4b2" stroke-width="1" opacity=".65"/>`;
  }).join('');
  const dots = Array.from({ length: 18 }, () => {
    const cx = rnd() * 120;
    const cy = rnd() * 40;
    const r = 0.4 + rnd() * 1.1;
    return `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${r.toFixed(1)}" fill="#9aa4b2" opacity=".45"/>`;
  }).join('');
  return `<svg class="captcha-svg" xmlns="http://www.w3.org/2000/svg" width="120" height="40" viewBox="0 0 120 40" role="img" aria-label="图形验证码"><rect width="120" height="40" rx="8" fill="#f4f7fb"/>${lines}${dots}${chars}</svg>`;
}

/**
 * 生成验证码。
 * 返回的 answer 只在服务端测试/内部使用，页面只输出 svg 与 token。
 */
export async function createCaptcha(env, db, { ttlMs = CAPTCHA_TTL_MS } = {}) {
  const answer = Array.from({ length: 4 }, () => {
    const buf = crypto.getRandomValues(new Uint8Array(1));
    return ALPHABET[buf[0] % ALPHABET.length];
  }).join('');
  const exp = Date.now() + ttlMs;
  const nonce = randomHex(8);
  const secret = await getSecret(env, db);
  const mask = await hmac(secret, `mask:${nonce}`);
  const cipher = Uint8Array.from(
    [...answer].map((ch, i) => ch.charCodeAt(0) ^ mask[i % mask.length])
  );
  const enc = b64url(cipher);
  const sig = b64url(await hmac(secret, `${exp}.${nonce}.${enc}`));
  return { answer, token: `${exp}.${nonce}.${enc}.${sig}`, svg: renderSvg(answer, nonce) };
}

/** 校验用户输入；token 篡改、过期、答案不匹配都返回 false */
export async function verifyCaptcha(env, db, token, input) {
  const parts = String(token || '').split('.');
  if (parts.length !== 4) return false;
  const [expStr, nonce, enc, sig] = parts;
  if (!/^\d+$/.test(expStr) || !/^[A-Za-z0-9_-]+$/.test(nonce)) return false;
  if (!/^[A-Za-z0-9_-]+$/.test(enc) || !/^[A-Za-z0-9_-]+$/.test(sig)) return false;
  const exp = Number(expStr);
  const now = Date.now();
  if (!Number.isFinite(exp) || now > exp || exp - now > CAPTCHA_TTL_MS + 60_000) return false;
  const secret = await getSecret(env, db);
  const expected = b64url(await hmac(secret, `${expStr}.${nonce}.${enc}`));
  if (!timingSafeEqualStr(expected, sig)) return false;
  let answer = '';
  try {
    const mask = await hmac(secret, `mask:${nonce}`);
    const cipher = b64urlDecode(enc);
    answer = Array.from(cipher)
      .map((b, i) => String.fromCharCode(b ^ mask[i % mask.length]))
      .join('');
  } catch {
    return false;
  }
  return timingSafeEqualStr(answer, String(input || '').trim().toUpperCase());
}