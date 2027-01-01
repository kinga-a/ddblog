/**
 * WebDAV 自动备份：凭据加密 / 执行服务 / 内部 Cron 接口测试
 *
 *   node --test tests/test-backup-auto.mjs
 *
 * WebDAV 用 fetch 桩模拟（MKCOL/PUT/PROPFIND/DELETE），不发真实网络请求；
 * normalizeConfig 会拒绝回环地址，因此配置使用公网形态域名 + fetch 拦截。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  credentialSecret,
  isEncryptedSecret,
  encryptSecret,
  decryptSecret,
  resolveSecret,
} from '../src/backup-secrets.js';
import {
  runWebdavBackup,
  loadBackupSettings,
  autoBackupFileName,
  AUTO_BACKUP_FILE_RE,
  STATE_OPTION,
} from '../src/backup-runner.js';
import { handleInternalBackup } from '../src/controllers/internal-backup.js';
import { isEncryptedBackup, decryptBackup } from '../src/backup-crypto.js';
import { normalizeSchedule } from '../src/backup-schedule.js';

// 避免宿主机环境变量干扰
delete process.env.BACKUP_CREDENTIAL_SECRET;
delete process.env.INTERNAL_CRON_TOKEN;

const HOUR = 3600 * 1000;
const bj = (y, mo, d, h = 0, mi = 0) => Date.UTC(y, mo - 1, d, h, mi) - 8 * HOUR;

/** 内存 KV + 最小 db 接口（与 test-backup.mjs 同构） */
function makeDb(initial = {}) {
  const map = new Map(Object.entries(initial));
  const kv = {
    async get(key, type = 'text') {
      if (!map.has(key)) return null;
      const raw = map.get(key);
      if (type === 'json' || type?.type === 'json') {
        try { return JSON.parse(raw); } catch { return null; }
      }
      return raw;
    },
    async put(key, value) { map.set(key, String(value)); },
    async putJSON(key, obj) { map.set(key, JSON.stringify(obj)); },
    async delete(key) { map.delete(key); },
    async deleteBatch(keys) { for (const k of keys) map.delete(k); },
    async listKeys(prefix = '') { return [...map.keys()].filter((k) => k.startsWith(prefix)).sort(); },
  };
  return {
    kv,
    map,
    async getOption(name, fallback = null) {
      const raw = map.get(`opt:${name}`);
      if (raw === undefined) return fallback;
      try { return JSON.parse(raw); } catch { return fallback; }
    },
    async setOption(name, value) { map.set(`opt:${name}`, JSON.stringify(value)); },
    async getOptions() {
      const out = {};
      for (const [k, v] of map) {
        if (!k.startsWith('opt:')) continue;
        try { out[k.slice(4)] = JSON.parse(v); } catch { /* skip */ }
      }
      return out;
    },
    async listContentsIndex({ type = 'post' } = {}) {
      const idx = JSON.parse(map.get('idx:posts') || '[]');
      const items = idx.filter((e) => e.type === type);
      return { items, total: items.length };
    },
  };
}

const BASE_CONFIG = {
  url: 'https://dav.example.com',
  username: 'user',
  password: 'pass',
  backupPassword: '',
  dir: 'backups/ddblog',
  keep: 2,
  schedule: { enabled: true, frequency: 'daily', time: '03:30', tzOffset: 8 },
};

function seedDb(config = BASE_CONFIG, extra = {}) {
  return makeDb({
    'opt:title': JSON.stringify('测试站点'),
    'opt:backup:webdav': JSON.stringify(config),
    'post:1': JSON.stringify({ cid: 1, title: '文章一', type: 'post', created: 1, text: '正文' }),
    'idx:posts': JSON.stringify([{ cid: 1, type: 'post' }]),
    'idx:cmts': JSON.stringify([]),
    'idx:metas': JSON.stringify([]),
    ...extra,
  });
}

/**
 * fetch 桩：模拟 WebDAV 服务。
 * opts.putStatus 控制 PUT 返回码；store 预置远程文件。
 */
function stubDav({ store = new Map(), putStatus = 201 } = {}) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const method = init.method || 'GET';
    const u = new URL(String(url));
    const name = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() || '');
    calls.push({ method, url: String(url), body: init.body });
    if (method === 'MKCOL') return new Response('', { status: 405 }); // 目录已存在
    if (method === 'PUT') {
      if (putStatus !== 201 && putStatus !== 200 && putStatus !== 204) return new Response('err', { status: putStatus });
      store.set(name, String(init.body));
      return new Response('', { status: putStatus });
    }
    if (method === 'PROPFIND') {
      const list = [...store.entries()]
        .map(([n, v]) => `<d:response><d:href>/backups/ddblog/${n}</d:href><d:propstat><d:prop><d:getcontentlength>${v.length}</d:getcontentlength><d:resourcetype/></d:prop></d:propstat></d:response>`)
        .join('');
      return new Response(`<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">${list}</d:multistatus>`, {
        status: 207,
        headers: { 'Content-Type': 'application/xml' },
      });
    }
    if (method === 'DELETE') {
      store.delete(name);
      return new Response(null, { status: 204 });
    }
    return new Response('', { status: 405 });
  };
  return {
    calls,
    store,
    restore() { globalThis.fetch = original; },
  };
}

// ---------------- 凭据静态加密 ----------------

test('凭据加密：往返、明文兼容与错误密钥', async () => {
  const secret = 'a'.repeat(64);
  const enc = await encryptSecret('p@ss汉字', secret);
  assert.ok(isEncryptedSecret(enc));
  assert.notEqual(enc, 'p@ss汉字');
  assert.equal(await decryptSecret(enc, secret), 'p@ss汉字');
  assert.equal(await resolveSecret(enc, secret), 'p@ss汉字');
  assert.equal(await resolveSecret('legacy-plain', secret), 'legacy-plain');

  await assert.rejects(() => decryptSecret(enc, 'b'.repeat(64)), /BACKUP_CREDENTIAL_SECRET/);
  await assert.rejects(() => decryptSecret(enc, ''), /BACKUP_CREDENTIAL_SECRET/);
  await assert.rejects(() => decryptSecret('enc:v1:%%%bad', secret), /损坏/);

  // 未配置根密钥：原样明文
  assert.equal(await encryptSecret('plain', ''), 'plain');
  assert.equal(credentialSecret({ BACKUP_CREDENTIAL_SECRET: ' x ' }), 'x');
  assert.equal(credentialSecret({}), '');
});

// ---------------- 执行服务 ----------------

test('runner：到点执行成功，写入状态与下次计划', async () => {
  const dav = stubDav();
  try {
    const db = seedDb();
    const now = bj(2027, 1, 1, 3, 31);
    const r = await runWebdavBackup({ db, env: {}, reason: 'schedule', now });
    assert.equal(r.ok, true);
    assert.ok(AUTO_BACKUP_FILE_RE.test(r.fileName), `文件名应符合自动备份命名：${r.fileName}`);
    assert.ok(dav.store.has(r.fileName));

    const state = await db.getOption(STATE_OPTION);
    assert.equal(state.lastStatus, 'ok');
    assert.equal(state.lastFileName, r.fileName);
    assert.equal(state.lock, null);
    assert.ok(state.lastSuccessAt >= now);
    assert.equal(state.nextRunAt, bj(2027, 1, 2, 3, 30));

    // 同一计划再次唤醒 → already_run，不再上传
    const again = await runWebdavBackup({ db, env: {}, reason: 'schedule', now: now + 5 * 60 * 1000 });
    assert.equal(again.ok, true);
    assert.equal(again.skipped, 'already_run');
    assert.equal(dav.calls.filter((c) => c.method === 'PUT').length, 1);
  } finally {
    dav.restore();
  }
});

test('runner：未到点 skipped，不触碰 WebDAV', async () => {
  const dav = stubDav();
  try {
    const db = seedDb();
    const r = await runWebdavBackup({ db, env: {}, reason: 'schedule', now: bj(2027, 1, 1, 2, 0) });
    assert.equal(r.ok, true);
    assert.equal(r.skipped, 'before_time');
    assert.equal(dav.calls.length, 0);
  } finally {
    dav.restore();
  }
});

test('runner：有效锁存在时跳过（force 也不绕过）', async () => {
  const dav = stubDav();
  try {
    const now = bj(2027, 1, 1, 3, 31);
    const db = seedDb(BASE_CONFIG, {
      [`opt:${STATE_OPTION}`]: JSON.stringify({
        lock: { owner: 'other', reason: 'schedule', acquiredAt: now - 1000, expiresAt: now + 60 * 1000 },
      }),
    });
    const r = await runWebdavBackup({ db, env: {}, reason: 'manual', force: true, now });
    assert.equal(r.ok, true);
    assert.equal(r.skipped, 'locked');
    assert.equal(dav.calls.length, 0);
    // 锁未被破坏
    const state = await db.getOption(STATE_OPTION);
    assert.equal(state.lock.owner, 'other');
  } finally {
    dav.restore();
  }
});

test('runner：清理只删自家备份，外部文件保留', async () => {
  const store = new Map([
    ['5iblog-20261225-033000.json', '{}'],
    ['5iblog-20261226-033000.json', '{}'],
    ['ddblog-20261227-033000-abcd1234.json', '{}'],
    ['5iblog-20261228-033000.json', '{}'],
    ['notes.json', '{"user":"data"}'],
  ]);
  const dav = stubDav({ store });
  try {
    const db = seedDb(); // keep = 2
    const r = await runWebdavBackup({ db, env: {}, reason: 'manual', force: true, now: bj(2027, 1, 1, 12) });
    assert.equal(r.ok, true);
    assert.ok(store.has('notes.json'), '用户自己的 JSON 不能被删');
    const own = [...store.keys()].filter((n) => AUTO_BACKUP_FILE_RE.test(n));
    assert.equal(own.length, 2, '自家备份应只保留 keep 份');
    assert.ok(own.includes(r.fileName), '最新上传的备份必须保留');
    const state = await db.getOption(STATE_OPTION);
    assert.equal(state.lastCleanup.removed, 3);
    assert.equal(state.lastCleanup.error, '');
  } finally {
    dav.restore();
  }
});

test('runner：上传失败进入 15 分钟退避并释放锁', async () => {
  const dav = stubDav({ putStatus: 500 });
  try {
    const db = seedDb();
    const now = bj(2027, 1, 1, 3, 31);
    const r = await runWebdavBackup({ db, env: {}, reason: 'schedule', now });
    assert.equal(r.ok, false);
    assert.equal(r.status, 422);
    assert.match(r.error, /500/);

    const state = await db.getOption(STATE_OPTION);
    assert.equal(state.lastStatus, 'error');
    assert.equal(state.lock, null);
    assert.ok(state.nextRetryAt >= now + 15 * 60 * 1000);

    const backoff = await runWebdavBackup({ db, env: {}, reason: 'schedule', now: now + 5 * 60 * 1000 });
    assert.equal(backoff.skipped, 'retry_backoff');
  } finally {
    dav.restore();
  }
});

test('runner：配置备份密码时上传密文，可解密还原', async () => {
  const dav = stubDav();
  try {
    const db = seedDb({ ...BASE_CONFIG, backupPassword: 'secret-pass' });
    const r = await runWebdavBackup({ db, env: {}, meta: { title: '测试站点' }, reason: 'manual', force: true, now: bj(2027, 1, 1, 12) });
    assert.equal(r.ok, true);
    const uploaded = JSON.parse(dav.store.get(r.fileName));
    assert.ok(isEncryptedBackup(uploaded), '上传内容应为加密信封');
    const plain = await decryptBackup(uploaded, 'secret-pass');
    assert.equal(plain.site.title, '测试站点');
    // WebDAV 配置与运行状态不进入备份
    assert.equal(plain.data['opt:backup:webdav'], undefined);
    assert.equal(plain.data[`opt:${STATE_OPTION}`], undefined);
  } finally {
    dav.restore();
  }
});

test('runner：上传成功但状态写失败 → ok + stateWarning', async () => {
  const dav = stubDav();
  try {
    const db = seedDb();
    const origSet = db.setOption.bind(db);
    let failed = false;
    db.setOption = async (name, value) => {
      // 锁写入放行；成功后的最终状态写入抛错一次
      if (name === STATE_OPTION && value.lastStatus === 'ok' && !failed) {
        failed = true;
        throw new Error('kv unavailable');
      }
      return origSet(name, value);
    };
    const r = await runWebdavBackup({ db, env: {}, reason: 'manual', force: true, now: bj(2027, 1, 1, 12) });
    assert.equal(r.ok, true, '上传已成功不能报失败，避免下轮重复上传');
    assert.ok(r.stateWarning);
    assert.ok(dav.store.has(r.fileName));
  } finally {
    dav.restore();
  }
});

test('runner：未配置 WebDAV / 密钥变更的可操作错误', async () => {
  const empty = makeDb({});
  const r = await runWebdavBackup({ db: empty, env: {}, now: Date.now() });
  assert.equal(r.ok, false);
  assert.equal(r.status, 400);

  const enc = await encryptSecret('pass', 'k1'.repeat(32));
  const db = seedDb({ ...BASE_CONFIG, password: undefined, passwordEnc: enc });
  const r2 = await runWebdavBackup({ db, env: { BACKUP_CREDENTIAL_SECRET: 'k2'.repeat(32) }, now: Date.now() });
  assert.equal(r2.ok, false);
  assert.equal(r2.status, 422);
  assert.match(r2.error, /BACKUP_CREDENTIAL_SECRET/);
});

test('loadBackupSettings：兼容旧明文配置，keep 默认 30', async () => {
  const db = seedDb({ url: 'https://dav.example.com', username: 'u', password: 'p', dir: 'backups/ddblog' });
  const s = await loadBackupSettings(db, {});
  assert.equal(s.conn.password, 'p');
  assert.equal(s.conn.keep, 30);
  assert.equal(s.schedule.enabled, false);
  assert.equal(s.schedule.time, '03:30');
  assert.equal(s.cleanupEnabled, true);
  assert.equal(s.secretError, '');
});

test('autoBackupFileName：随机后缀且互不相同', () => {
  const a = autoBackupFileName(bj(2027, 1, 1, 3, 30));
  const b = autoBackupFileName(bj(2027, 1, 1, 3, 30));
  assert.ok(AUTO_BACKUP_FILE_RE.test(a));
  assert.notEqual(a, b);
});

// ---------------- 内部 Cron 接口 ----------------

const TOKEN = 'f'.repeat(64);

function cronRequest({ method = 'POST', headers = {}, body } = {}) {
  return new Request('https://blog.example.com/internal/backup', {
    method,
    headers,
    body: body === undefined ? (method === 'POST' ? '{}' : undefined) : JSON.stringify(body),
  });
}

async function callCron(db, { env = { INTERNAL_CRON_TOKEN: TOKEN }, request, query = '' } = {}) {
  const url = new URL(`https://blog.example.com/internal/backup${query}`);
  const res = await handleInternalBackup({ db, request: request || cronRequest(), env, url });
  return { status: res.status, body: await res.json() };
}

test('cron：未配置 token 404、错误 token 401、非 POST 405', async () => {
  const db = seedDb();
  const off = await callCron(db, { env: {} });
  assert.equal(off.status, 404);

  const bad = await callCron(db, { request: cronRequest({ headers: { 'x-cron-token': 'wrong' } }) });
  assert.equal(bad.status, 401);

  // 长度不同 / 长度相同内容不同都拒绝
  const bad2 = await callCron(db, { request: cronRequest({ headers: { 'x-cron-token': TOKEN.slice(0, 32) } }) });
  assert.equal(bad2.status, 401);

  const get = await callCron(db, { request: cronRequest({ method: 'GET', headers: { 'x-cron-token': TOKEN } }) });
  assert.equal(get.status, 405);
});

test('cron：header / Bearer / query 三种鉴权通道', async () => {
  const dav = stubDav();
  try {
    const db = seedDb({ ...BASE_CONFIG, schedule: { enabled: false } });
    const h = await callCron(db, { request: cronRequest({ headers: { 'x-cron-token': TOKEN } }) });
    assert.equal(h.status, 200);
    assert.equal(h.body.skipped, 'disabled');

    const b = await callCron(db, { request: cronRequest({ headers: { Authorization: `Bearer ${TOKEN}` } }) });
    assert.equal(b.status, 200);

    const q = await callCron(db, { query: `?token=${TOKEN}` });
    assert.equal(q.status, 200);
  } finally {
    dav.restore();
  }
});

test('cron：未配置 WebDAV 400；force 执行成功；失败 422', async () => {
  const noConf = await callCron(makeDb({}), { request: cronRequest({ headers: { 'x-cron-token': TOKEN } }) });
  assert.equal(noConf.status, 400);

  const dav = stubDav();
  try {
    const db = seedDb();
    const ok = await callCron(db, {
      request: cronRequest({ headers: { 'x-cron-token': TOKEN }, body: { force: true } }),
    });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.ok, true);
    assert.ok(ok.body.fileName);
    assert.ok(ok.body.nextRunAt > 0);
  } finally {
    dav.restore();
  }

  const davFail = stubDav({ putStatus: 500 });
  try {
    const db = seedDb();
    const fail = await callCron(db, {
      request: cronRequest({ headers: { 'x-cron-token': TOKEN }, body: { force: true } }),
    });
    assert.equal(fail.status, 422);
    assert.equal(fail.body.ok, false);
    assert.match(fail.body.error, /500/);
  } finally {
    davFail.restore();
  }
});
