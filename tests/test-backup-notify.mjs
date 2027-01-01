/**
 * 备份通知：事件默认开关 / 文案 / runner 成功失败触发
 *
 *   node --test tests/test-backup-notify.mjs
 *
 * 统一 global fetch 桩按 host 路由：dav.example.com 模拟 WebDAV，
 * hook.example.com 模拟通知 Webhook，互不干扰。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  NOTIFY_EVENTS,
  defaultNotificationConfig,
  normalizeNotificationConfig,
  buildNotificationMessage,
} from '../src/notifications.js';
import { runWebdavBackup, STATE_OPTION } from '../src/backup-runner.js';

delete process.env.BACKUP_CREDENTIAL_SECRET;
delete process.env.INTERNAL_CRON_TOKEN;

const HOUR = 3600 * 1000;
const bj = (y, mo, d, h = 0, mi = 0) => Date.UTC(y, mo - 1, d, h, mi) - 8 * HOUR;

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

function notifyConfig({ success = false, failed = true } = {}) {
  return {
    version: 1,
    enabled: true,
    events: { backup_success: success, backup_failed: failed },
    channels: [{ id: 'ch1', type: 'webhook', name: 'hook', enabled: true, url: 'https://hook.example.com/backup', secret: '' }],
  };
}

function seedDb({ config = BASE_CONFIG, notify = null, state = null } = {}) {
  const extra = {};
  if (notify) extra['opt:notify:config'] = JSON.stringify(notify);
  if (state) extra[`opt:${STATE_OPTION}`] = JSON.stringify(state);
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

function stubFetch({ putStatus = 201, hookStatus = 200 } = {}) {
  const davCalls = [];
  const notifyCalls = [];
  const store = new Map();
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(String(url));
    const method = init.method || 'GET';
    if (u.hostname === 'hook.example.com') {
      notifyCalls.push({ url: String(url), event: (init.headers || {})['X-Ddblog-Event'], body: init.body });
      return new Response('', { status: hookStatus });
    }
    const name = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() || '');
    davCalls.push({ method, name });
    if (method === 'MKCOL') return new Response('', { status: 405 });
    if (method === 'PUT') {
      if (![200, 201, 204].includes(putStatus)) return new Response('err', { status: putStatus });
      store.set(name, String(init.body));
      return new Response('', { status: putStatus });
    }
    if (method === 'PROPFIND') {
      const list = [...store.entries()]
        .map(([n, v]) => `<d:response><d:href>/backups/ddblog/${n}</d:href><d:propstat><d:prop><d:getcontentlength>${v.length}</d:getcontentlength><d:resourcetype/></d:prop></d:propstat></d:response>`)
        .join('');
      return new Response(`<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">${list}</d:multistatus>`, {
        status: 207, headers: { 'Content-Type': 'application/xml' },
      });
    }
    if (method === 'DELETE') { store.delete(name); return new Response(null, { status: 204 }); }
    return new Response('', { status: 405 });
  };
  return { davCalls, notifyCalls, store, restore() { globalThis.fetch = original; } };
}

// ---------------- 事件定义与默认开关 ----------------

test('备份事件已注册且分组为 backup，默认成功关/失败开', () => {
  const keys = NOTIFY_EVENTS.map((e) => e.key);
  assert.ok(keys.includes('backup_success'));
  assert.ok(keys.includes('backup_failed'));
  assert.equal(NOTIFY_EVENTS.find((e) => e.key === 'backup_success').group, 'backup');
  assert.equal(NOTIFY_EVENTS.find((e) => e.key === 'backup_failed').group, 'backup');

  const def = defaultNotificationConfig();
  assert.equal(def.events.backup_success, false);
  assert.equal(def.events.backup_failed, true);

  // 部分配置不覆盖默认：未提供备份事件时仍取默认
  const norm = normalizeNotificationConfig({ enabled: true, events: { comment_pending: true } });
  assert.equal(norm.events.backup_success, false);
  assert.equal(norm.events.backup_failed, true);
});

// ---------------- 文案 ----------------

test('备份成功文案区分自动/手动并带文件名', () => {
  const auto = buildNotificationMessage('backup_success', { fileName: '5iblog-20270101-033000-abcd1234.json', trigger: 'schedule' });
  assert.equal(auto.title, '备份成功');
  assert.match(auto.body, /自动/);
  assert.match(auto.body, /5iblog-20270101-033000-abcd1234\.json/);

  const manual = buildNotificationMessage('backup_success', { fileName: 'x.json', trigger: 'manual' });
  assert.match(manual.body, /手动/);
});

test('备份失败文案：自动提示退避重试，手动提示检查配置', () => {
  const auto = buildNotificationMessage('backup_failed', { error: 'WebDAV 请求超时', trigger: 'schedule' });
  assert.equal(auto.title, '备份失败');
  assert.match(auto.body, /WebDAV 请求超时/);
  assert.match(auto.body, /自动重试/);

  const manual = buildNotificationMessage('backup_failed', { error: 'HTTP 500', trigger: 'manual' });
  assert.match(manual.body, /手动/);
  assert.match(manual.body, /检查/);
  assert.doesNotMatch(manual.body, /自动重试/);
});

test('备份通知不携带敏感字段', () => {
  const msg = buildNotificationMessage('backup_failed', { error: 'x', password: 'p', token: 't', secret: 's' });
  assert.equal(msg.data.password, undefined);
  assert.equal(msg.data.token, undefined);
  assert.equal(msg.data.secret, undefined);
});

// ---------------- runner 触发 ----------------

test('runner：成功默认不发通知（backup_success 关闭）', async () => {
  const f = stubFetch();
  try {
    const db = seedDb({ notify: notifyConfig({ success: false, failed: true }) });
    const r = await runWebdavBackup({ db, env: {}, reason: 'schedule', now: bj(2027, 1, 1, 3, 31) });
    assert.equal(r.ok, true);
    assert.equal(f.notifyCalls.length, 0);
  } finally { f.restore(); }
});

test('runner：开启成功通知后发送 backup_success', async () => {
  const f = stubFetch();
  try {
    const db = seedDb({ notify: notifyConfig({ success: true, failed: true }) });
    const r = await runWebdavBackup({ db, env: {}, reason: 'schedule', now: bj(2027, 1, 1, 3, 31) });
    assert.equal(r.ok, true);
    assert.equal(f.notifyCalls.length, 1);
    assert.equal(f.notifyCalls[0].event, 'backup_success');
    const body = JSON.parse(f.notifyCalls[0].body);
    assert.equal(body.event, 'backup_success');
    assert.match(body.data.fileName, /5iblog-/);
  } finally { f.restore(); }
});

test('runner：上传失败默认发送 backup_failed', async () => {
  const f = stubFetch({ putStatus: 500 });
  try {
    const db = seedDb({ notify: notifyConfig({ success: true, failed: true }) });
    const r = await runWebdavBackup({ db, env: {}, reason: 'schedule', now: bj(2027, 1, 1, 3, 31) });
    assert.equal(r.ok, false);
    assert.equal(f.notifyCalls.length, 1);
    assert.equal(f.notifyCalls[0].event, 'backup_failed');
    const body = JSON.parse(f.notifyCalls[0].body);
    assert.match(body.body, /500/);
  } finally { f.restore(); }
});

test('runner：关闭失败通知则失败也不发', async () => {
  const f = stubFetch({ putStatus: 500 });
  try {
    const db = seedDb({ notify: notifyConfig({ success: true, failed: false }) });
    const r = await runWebdavBackup({ db, env: {}, reason: 'schedule', now: bj(2027, 1, 1, 3, 31) });
    assert.equal(r.ok, false);
    assert.equal(f.notifyCalls.length, 0);
  } finally { f.restore(); }
});

test('runner：周期跳过（skipped）不发任何通知', async () => {
  const f = stubFetch();
  try {
    const db = seedDb({ notify: notifyConfig({ success: true, failed: true }) });
    const r = await runWebdavBackup({ db, env: {}, reason: 'schedule', now: bj(2027, 1, 1, 2, 0) });
    assert.equal(r.skipped, 'before_time');
    assert.equal(f.notifyCalls.length, 0);
    assert.equal(f.davCalls.length, 0);
  } finally { f.restore(); }
});

test('runner：通知渠道失败不影响备份结果', async () => {
  const f = stubFetch({ hookStatus: 500 });
  try {
    const db = seedDb({ notify: notifyConfig({ success: true, failed: true }) });
    const r = await runWebdavBackup({ db, env: {}, reason: 'schedule', now: bj(2027, 1, 1, 3, 31) });
    assert.equal(r.ok, true, '通知失败不能把备份判失败');
    assert.ok(f.store.has(r.fileName));
    assert.equal(f.notifyCalls.length, 1);
  } finally { f.restore(); }
});

test('runner：手动备份失败也发 backup_failed（手动文案）', async () => {
  const f = stubFetch({ putStatus: 500 });
  try {
    const db = seedDb({ notify: notifyConfig({ success: true, failed: true }) });
    const r = await runWebdavBackup({ db, env: {}, reason: 'manual', force: true, now: bj(2027, 1, 1, 12) });
    assert.equal(r.ok, false);
    assert.equal(f.notifyCalls.length, 1);
    const body = JSON.parse(f.notifyCalls[0].body);
    assert.equal(body.event, 'backup_failed');
    assert.match(body.body, /手动/);
  } finally { f.restore(); }
});