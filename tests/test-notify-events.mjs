/**
 * 新增通知事件：默认开关 / 分组 / 文案 / 门控 / 登录成功与应急重置接线
 *
 *   node --test tests/test-notify-events.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  NOTIFY_EVENTS,
  NOTIFY_GROUPS,
  defaultNotificationConfig,
  normalizeNotificationConfig,
  buildNotificationMessage,
  dispatchNotification,
  flushNotificationTasks,
} from '../src/notifications.js';
import { loginSuccess } from '../src/controllers/admin/auth.js';
import { handleAdminReset } from '../src/controllers/admin-reset.js';

delete process.env.BACKUP_CREDENTIAL_SECRET;
delete process.env.INTERNAL_CRON_TOKEN;
delete process.env.ADMIN_RESET_TOKEN;

const NEW_KEYS = ['emergency_reset', 'backup_restore', 'new_comment', 'comment_abuse', 'webdav_config_changed', 'login_success'];

function makeDb(initial = {}, user = { uid: 1, name: 'admin', sessionVersion: 0 }) {
  const map = new Map(Object.entries(initial));
  const kv = {
    async get(key, type = 'text') {
      if (!map.has(key)) return null;
      const raw = map.get(key);
      if (type === 'json' || type?.type === 'json') { try { return JSON.parse(raw); } catch { return null; } }
      return raw;
    },
    async getJSON(key) { try { return JSON.parse(map.get(key)); } catch { return null; } },
    async put(key, value) { map.set(key, String(value)); },
    async putJSON(key, obj) { map.set(key, JSON.stringify(obj)); },
    async delete(key) { map.delete(key); },
    async listKeys(prefix = '') { return [...map.keys()].filter((k) => k.startsWith(prefix)).sort(); },
  };
  return {
    kv, map,
    async getOption(name, fallback = null) {
      const raw = map.get(`opt:${name}`);
      if (raw === undefined) return fallback;
      try { return JSON.parse(raw); } catch { return fallback; }
    },
    async setOption(name, value) { map.set(`opt:${name}`, JSON.stringify(value)); },
    async getUserByName(name) { return name === user.name ? user : null; },
    async getUser(uid) { return Number(uid) === Number(user.uid) ? user : null; },
    async updateUser() { return user; },
    async createSession() { return 'sess-token'; },
  };
}

function notifyConfig(events) {
  return {
    version: 1, enabled: true, events,
    channels: [{ id: 'ch1', type: 'webhook', name: 'hook', enabled: true, url: 'https://hook.example.com/n', secret: '' }],
  };
}

function stubHook() {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(String(url));
    if (u.hostname === 'hook.example.com') {
      calls.push({ event: (init.headers || {})['X-Ddblog-Event'], body: init.body });
      return new Response('', { status: 200 });
    }
    return new Response('', { status: 404 });
  };
  return { calls, restore() { globalThis.fetch = original; } };
}

// ---------------- 默认开关与分组 ----------------

test('六个新事件默认开关：重置/恢复开，其余关', () => {
  const def = defaultNotificationConfig();
  assert.equal(def.events.emergency_reset, true);
  assert.equal(def.events.backup_restore, true);
  assert.equal(def.events.new_comment, false);
  assert.equal(def.events.comment_abuse, false);
  assert.equal(def.events.login_success, false);
  assert.equal(def.events.webdav_config_changed, false);
  // 既有默认不被破坏
  assert.equal(def.events.comment_pending, true);
  assert.equal(def.events.backup_failed, true);
  assert.equal(def.events.content_unpublished, false);
  // 部分配置不覆盖未提供的新事件默认
  const norm = normalizeNotificationConfig({ enabled: true, events: { comment_pending: true } });
  assert.equal(norm.events.emergency_reset, true);
  assert.equal(norm.events.login_success, false);
});

test('所有事件都归属三个分组之一', () => {
  assert.equal(NOTIFY_GROUPS.length, 3);
  const groupKeys = new Set(NOTIFY_GROUPS.map((g) => g.key));
  for (const key of NEW_KEYS) assert.ok(NOTIFY_EVENTS.some((e) => e.key === key), `缺少事件 ${key}`);
  for (const event of NOTIFY_EVENTS) {
    assert.ok(groupKeys.has(event.group), `事件 ${event.key} 分组非法：${event.group}`);
  }
});

// ---------------- 文案 ----------------

test('新事件文案与敏感字段过滤', () => {
  assert.equal(buildNotificationMessage('emergency_reset', { username: 'admin', ipHash: 'abc', password: 'x' }).title, '应急密码重置');
  assert.match(buildNotificationMessage('emergency_reset', { username: 'admin' }).body, /ADMIN_RESET_TOKEN/);
  assert.equal(buildNotificationMessage('emergency_reset', { password: 'x' }).data.password, undefined);

  assert.equal(buildNotificationMessage('login_success', { username: 'admin' }).title, '后台登录成功');

  const wall = buildNotificationMessage('new_comment', { author: '访客', postTitle: '留言本', excerpt: '你好', guestbook: true });
  assert.equal(wall.title, '新留言');
  const cmt = buildNotificationMessage('new_comment', { author: '访客', postTitle: '文章', excerpt: 'Hi', guestbook: false });
  assert.equal(cmt.title, '新评论');

  assert.match(buildNotificationMessage('comment_abuse', { kind: 'honeypot', postTitle: '文章' }).body, /蜜罐命中/);
  assert.match(buildNotificationMessage('comment_abuse', { kind: 'rate' }).body, /评论限流/);

  const restore = buildNotificationMessage('backup_restore', { source: 'WebDAV', mode: 'replace', written: 42 });
  assert.equal(restore.title, '备份恢复');
  assert.match(restore.body, /覆盖/);
  assert.match(restore.body, /42/);

  const conf = buildNotificationMessage('webdav_config_changed', { host: 'dav.example.com', dir: 'backups/ddblog', password: 'x' });
  assert.equal(conf.title, 'WebDAV 配置变更');
  assert.match(conf.body, /dav\.example\.com/);
  assert.equal(conf.data.password, undefined);
});

// ---------------- 门控 ----------------

test('dispatch：开启的新事件外发、关闭的跳过', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ event: init.headers['X-Ddblog-Event'] }); return new Response('', { status: 200 }); };
  const db = makeDb({ 'opt:notify:config': JSON.stringify(notifyConfig({ emergency_reset: true, login_success: false })) });

  const on = await dispatchNotification(db, 'emergency_reset', { username: 'admin' }, { fetchImpl });
  assert.equal(on.skipped, false);
  assert.equal(calls[0].event, 'emergency_reset');

  const off = await dispatchNotification(db, 'login_success', { username: 'admin' }, { fetchImpl });
  assert.equal(off.skipped, true);
  assert.equal(calls.length, 1);
});

// ---------------- 接线：登录成功 ----------------

test('loginSuccess：带 ctx 时按开关发 login_success', async () => {
  const hook = stubHook();
  try {
    const db = makeDb({ 'opt:notify:config': JSON.stringify(notifyConfig({ login_success: true })) });
    const ctx = { db, request: new Request('https://blog.example.com/admin/login', { method: 'POST' }), env: {}, options: { title: '测试站点' }, siteUrl: 'https://blog.example.com' };
    const res = await loginSuccess(db, { uid: 1, name: 'admin' }, ctx);
    assert.equal(res.status, 302);
    await flushNotificationTasks();
    assert.equal(hook.calls.length, 1);
    assert.equal(hook.calls[0].event, 'login_success');
  } finally { hook.restore(); }
});

test('loginSuccess：关闭开关或无 ctx 不发', async () => {
  const hook = stubHook();
  try {
    const db = makeDb({ 'opt:notify:config': JSON.stringify(notifyConfig({ login_success: false })) });
    const ctx = { db, request: new Request('https://blog.example.com/admin/login', { method: 'POST' }), env: {}, options: { title: 't' }, siteUrl: 'https://blog.example.com' };
    await loginSuccess(db, { uid: 1, name: 'admin' }, ctx);
    await flushNotificationTasks();
    assert.equal(hook.calls.length, 0);
  } finally { hook.restore(); }
});

// ---------------- 接线：应急重置 ----------------

test('handleAdminReset：重置成功发 emergency_reset', async () => {
  const hook = stubHook();
  const token = 'r'.repeat(48);
  try {
    const db = makeDb({ 'opt:notify:config': JSON.stringify(notifyConfig({ emergency_reset: true })) });
    const form = new FormData();
    form.set('token', token);
    form.set('name', 'admin');
    form.set('password', 'newpassword123');
    form.set('password2', 'newpassword123');
    const request = new Request('https://blog.example.com/admin/reset', {
      method: 'POST', headers: { Host: 'blog.example.com' }, body: form,
    });
    const ctx = { db, request, env: { ADMIN_RESET_TOKEN: token }, options: { title: '测试站点' }, siteUrl: 'https://blog.example.com' };
    const res = await handleAdminReset(ctx);
    assert.equal(res.status, 302);
    await flushNotificationTasks();
    assert.equal(hook.calls.length, 1);
    assert.equal(hook.calls[0].event, 'emergency_reset');
    const body = JSON.parse(hook.calls[0].body);
    assert.equal(body.data.username, 'admin');
    assert.equal(body.data.password, undefined);
  } finally { hook.restore(); }
});

test('handleAdminReset：token 错误不重置也不通知', async () => {
  const hook = stubHook();
  try {
    const db = makeDb({ 'opt:notify:config': JSON.stringify(notifyConfig({ emergency_reset: true })) });
    const form = new FormData();
    form.set('token', 'wrong');
    form.set('name', 'admin');
    form.set('password', 'newpassword123');
    form.set('password2', 'newpassword123');
    const request = new Request('https://blog.example.com/admin/reset', { method: 'POST', headers: { Host: 'blog.example.com' }, body: form });
    const ctx = { db, request, env: { ADMIN_RESET_TOKEN: 'r'.repeat(48) }, options: { title: 't' }, siteUrl: 'https://blog.example.com' };
    const res = await handleAdminReset(ctx);
    assert.equal(res.status, 200); // 返回表单页（含错误），非 302
    await flushNotificationTasks();
    assert.equal(hook.calls.length, 0);
  } finally { hook.restore(); }
});