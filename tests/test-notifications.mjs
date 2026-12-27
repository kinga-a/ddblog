import test from 'node:test';
import assert from 'node:assert/strict';
import {
  NOTIFY_CONFIG_KEY,
  defaultNotificationConfig,
  normalizeNotificationConfig,
  loadNotificationConfig,
  saveNotificationConfig,
  buildNotificationMessage,
  dispatchNotification,
  validateNotificationUrl,
  scheduleNotification,
  flushNotificationTasks,
} from '../src/notifications.js';
import { notificationAction } from '../src/controllers/admin/notifications.js';

function createDb(config = null) {
  const store = new Map();
  if (config) store.set(NOTIFY_CONFIG_KEY, config);
  return {
    store,
    async getOption(key) {
      return store.has(key) ? store.get(key) : null;
    },
    async setOption(key, value) {
      store.set(key, value);
    },
  };
}

function jsonResponse(body = { ok: 1 }, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

test('通知配置默认关闭，事件白名单可规范化', () => {
  const config = normalizeNotificationConfig({
    enabled: true,
    events: { comment_pending: false, unknown: true },
    channels: [{ type: 'webhook', url: 'https://example.com/hook' }],
  });
  assert.equal(config.enabled, true);
  assert.equal(config.events.comment_pending, false);
  assert.equal(config.events.auth_locked, true);
  assert.equal(config.events.unknown, undefined);
  assert.equal(config.channels[0].type, 'webhook');
  assert.ok(config.channels[0].id);
});

test('load/save 使用独立 KV 选项', async () => {
  const db = createDb();
  const initial = await loadNotificationConfig(db);
  assert.equal(initial.enabled, false);
  await saveNotificationConfig(db, { ...initial, enabled: true });
  const reloaded = await loadNotificationConfig(db);
  assert.equal(reloaded.enabled, true);
});

test('待审评论消息包含作者、文章和摘要，不包含邮箱', () => {
  const message = buildNotificationMessage('comment_pending', {
    author: '小明',
    postTitle: '测试文章',
    excerpt: '这是一条待审评论',
    mail: 'secret@example.com',
  });
  assert.match(message.title, /待审核/);
  assert.match(message.body, /小明/);
  assert.match(message.body, /测试文章/);
  assert.match(message.body, /这是一条待审评论/);
  assert.equal(JSON.stringify(message.data).includes('secret@example.com'), false);
});

test('启用的 Webhook 事件会带签名和事件头', async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    return jsonResponse();
  };
  const db = createDb({
    enabled: true,
    events: { comment_pending: true },
    channels: [{
      id: 'ch1',
      type: 'webhook',
      name: 'hook',
      enabled: true,
      url: 'https://hook.example.com/ddblog',
      secret: 'sign-secret',
    }],
  });

  const result = await dispatchNotification(db, 'comment_pending', {
    cid: 12,
    author: '访客',
    excerpt: '请审核',
  }, { fetchImpl, siteUrl: 'https://blog.example.com' });

  assert.equal(result.skipped, false);
  assert.equal(result.results[0].ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://hook.example.com/ddblog');
  assert.equal(calls[0].options.method, 'POST');
  assert.equal(calls[0].options.headers['X-Ddblog-Event'], 'comment_pending');
  assert.match(calls[0].options.headers['X-Ddblog-Signature'], /^sha256=[0-9a-f]{64}$/);
  const body = JSON.parse(calls[0].options.body);
  assert.equal(body.event, 'comment_pending');
  assert.equal(body.data.cid, 12);
  assert.equal(body.data.url, 'https://blog.example.com/archives/12/');
});

test('关闭的事件和无渠道均不发送', async () => {
  let called = 0;
  const fetchImpl = async () => { called += 1; return jsonResponse(); };
  const disabledEventDb = createDb({
    enabled: true,
    events: { auth_locked: false },
    channels: [{ id: 'a', type: 'webhook', enabled: true, url: 'https://example.com' }],
  });
  const r1 = await dispatchNotification(disabledEventDb, 'auth_locked', {}, { fetchImpl });
  assert.equal(r1.skipped, true);

  const noChannelDb = createDb({ enabled: true, events: { auth_locked: true }, channels: [] });
  const r2 = await dispatchNotification(noChannelDb, 'auth_locked', {}, { fetchImpl });
  assert.equal(r2.reason, 'no-channel');
  assert.equal(called, 0);
});

test('单个渠道失败不会让 dispatch 抛错', async () => {
  const db = createDb({
    enabled: true,
    events: { content_published: true },
    channels: [
      { id: 'bad', type: 'webhook', enabled: true, url: 'https://bad.example.com' },
      { id: 'good', type: 'webhook', enabled: true, url: 'https://good.example.com' },
    ],
  });
  const fetchImpl = async (url) => {
    if (url.includes('bad.example.com')) return new Response('err', { status: 500 });
    return jsonResponse();
  };
  const result = await dispatchNotification(db, 'content_published', { title: '文章' }, { fetchImpl });
  assert.equal(result.results[0].ok, false);
  assert.match(result.results[0].error, /HTTP 500/);
  assert.equal(result.results[1].ok, true);
});

test('Bark 渠道使用 /push JSON 载荷', async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    return jsonResponse({ code: 200, message: 'success' });
  };
  const db = createDb({
    enabled: true,
    events: { comment_pending: true },
    channels: [{
      id: 'bark',
      type: 'bark',
      name: 'Bark',
      enabled: true,
      server: 'https://bark.example.com/',
      deviceKey: 'device-key',
    }],
  });
  await dispatchNotification(db, 'comment_pending', { author: 'A', excerpt: 'B' }, { fetchImpl });
  assert.equal(calls[0].url, 'https://bark.example.com/push');
  const payload = JSON.parse(calls[0].options.body);
  assert.equal(payload.device_key, 'device-key');
  assert.equal(payload.group, 'ddblog');
  assert.ok(payload.title);
});

test('通知 URL 默认禁止本机地址', () => {
  assert.throws(() => validateNotificationUrl('http://127.0.0.1:8080/hook', 'Webhook', {}), /内网|本机/);
  assert.throws(() => validateNotificationUrl('not-a-url', 'Webhook', {}), /不合法/);
});

test('scheduleNotification 不阻塞且可在测试中 flush', async () => {
  let called = 0;
  const db = createDb({
    enabled: true,
    events: { content_deleted: true },
    channels: [{ id: 'w', type: 'webhook', enabled: true, url: 'https://example.com/hook' }],
  });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    called += 1;
    return jsonResponse();
  };
  try {
    scheduleNotification({ db, env: {}, siteUrl: 'https://example.com' }, 'content_deleted', { title: '旧文' });
    await flushNotificationTasks();
    assert.equal(called, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('后台 action 可保存事件开关、新增渠道并发送测试', async () => {
  const db = createDb(defaultNotificationConfig());
  const baseUrl = 'https://blog.example.com/admin/notifications';

  async function post(form) {
    const request = new Request(baseUrl, { method: 'POST', body: form });
    return notificationAction({
      db,
      request,
      url: new URL(baseUrl),
      env: {},
      options: { title: '测试博客' },
      siteUrl: 'https://blog.example.com',
    });
  }

  const settingsForm = new FormData();
  settingsForm.set('op', 'settings-save');
  settingsForm.set('enabled', 'on');
  settingsForm.set('event_comment_pending', 'on');
  const settingsRes = await post(settingsForm);
  assert.equal(settingsRes.status, 302);
  let config = await loadNotificationConfig(db);
  assert.equal(config.enabled, true);
  assert.equal(config.events.comment_pending, true);
  assert.equal(config.events.auth_locked, false);

  const addForm = new FormData();
  addForm.set('op', 'channel-save');
  addForm.set('type', 'webhook');
  addForm.set('name', '测试 Hook');
  addForm.set('enabled', 'on');
  addForm.set('url', 'https://hook.example.com/test');
  addForm.set('secret', 'abc');
  const addRes = await post(addForm);
  assert.equal(addRes.status, 302);
  config = await loadNotificationConfig(db);
  assert.equal(config.channels.length, 1);
  assert.equal(config.channels[0].secret, 'abc');

  const originalFetch = globalThis.fetch;
  let testBody = null;
  globalThis.fetch = async (url, options) => {
    testBody = options.body;
    return jsonResponse();
  };
  try {
    const testForm = new FormData();
    testForm.set('op', 'test');
    testForm.set('id', config.channels[0].id);
    const testRes = await post(testForm);
    assert.equal(testRes.status, 302);
    assert.ok(testRes.headers.get('Location').includes('ok='));
    assert.match(testBody, /消息通知测试/);
  } finally {
    globalThis.fetch = originalFetch;
  }

  const blankSecretForm = new FormData();
  blankSecretForm.set('op', 'channel-update');
  blankSecretForm.set('id', config.channels[0].id);
  blankSecretForm.set('type', 'webhook');
  blankSecretForm.set('name', '改名 Hook');
  blankSecretForm.set('enabled', 'on');
  blankSecretForm.set('url', 'https://hook.example.com/test');
  blankSecretForm.set('secret', '');
  await post(blankSecretForm);
  config = await loadNotificationConfig(db);
  assert.equal(config.channels[0].name, '改名 Hook');
  assert.equal(config.channels[0].secret, 'abc');
});

test('新增 Bark 渠道时可保存并立即发送测试', async () => {
  const db = createDb(defaultNotificationConfig());
  const baseUrl = 'https://blog.example.com/admin/notifications';
  const requestContext = {
    db,
    url: new URL(baseUrl),
    env: {},
    options: { title: '测试博客' },
    siteUrl: 'https://blog.example.com',
  };

  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    calls.push({ url, options });
    return jsonResponse({ code: 200, message: 'success' });
  };

  try {
    const form = new FormData();
    form.set('op', 'channel-save');
    form.set('intent', 'save-test');
    form.set('type', 'bark');
    form.set('name', '我的 Bark');
    form.set('enabled', 'on');
    form.set('server', 'https://bark.example.com');
    form.set('deviceKey', 'device-key');

    const res = await notificationAction({
      ...requestContext,
      request: new Request(baseUrl, { method: 'POST', body: form }),
    });

    assert.equal(res.status, 302);
    assert.ok(res.headers.get('Location').includes('ok='));
    const config = await loadNotificationConfig(db);
    assert.equal(config.channels[0].type, 'bark');
    assert.equal(config.channels[0].deviceKey, 'device-key');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://bark.example.com/push');
    const payload = JSON.parse(calls[0].options.body);
    assert.equal(payload.device_key, 'device-key');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('测试未通过时不会保存新渠道', async () => {
  const db = createDb(defaultNotificationConfig());
  const baseUrl = 'https://blog.example.com/admin/notifications';
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('server error', { status: 500 });

  try {
    const form = new FormData();
    form.set('op', 'channel-save');
    form.set('intent', 'test-save');
    form.set('type', 'webhook');
    form.set('name', '失败 Hook');
    form.set('url', 'https://hook.example.com/fail');
    form.set('secret', 'abc');

    const res = await notificationAction({
      db,
      request: new Request(baseUrl, { method: 'POST', body: form }),
      url: new URL(baseUrl),
      env: {},
      options: { title: '测试博客' },
      siteUrl: 'https://blog.example.com',
    });

    assert.equal(res.status, 302);
    const location = res.headers.get('Location');
    assert.match(location, /err=/);
    assert.match(location, /[?&]add=1/);
    assert.doesNotMatch(location, /[?&]ok=/);
    const config = await loadNotificationConfig(db);
    assert.equal(config.channels.length, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('新增渠道参数校验失败时通过 add 参数重开弹窗', async () => {
  const db = createDb(defaultNotificationConfig());
  const baseUrl = 'https://blog.example.com/admin/notifications';
  const form = new FormData();
  form.set('op', 'channel-save');
  form.set('intent', 'test-save');
  form.set('type', 'webhook');
  form.set('name', '缺少 URL');

  const res = await notificationAction({
    db,
    request: new Request(baseUrl, { method: 'POST', body: form }),
    url: new URL(baseUrl),
    env: {},
    options: { title: '测试博客' },
    siteUrl: 'https://blog.example.com',
  });

  assert.equal(res.status, 302);
  const location = res.headers.get('Location');
  assert.match(location, /err=/);
  assert.match(location, /[?&]add=1/);
  const config = await loadNotificationConfig(db);
  assert.equal(config.channels.length, 0);
});

test('卡片开关可停用渠道，编辑表单不会覆盖启停状态', async () => {
  const initial = defaultNotificationConfig();
  initial.channels = [{
    id: 'ch_toggle',
    type: 'bark',
    name: '我的 Bark',
    enabled: true,
    server: 'https://bark.example.com',
    deviceKey: 'device-key',
    createdAt: 1,
  }];
  const db = createDb(initial);
  const baseUrl = 'https://blog.example.com/admin/notifications';
  const call = async (form) => notificationAction({
    db,
    request: new Request(baseUrl, { method: 'POST', body: form }),
    url: new URL(baseUrl),
    env: {},
    options: { title: '测试博客' },
    siteUrl: 'https://blog.example.com',
  });

  const offForm = new FormData();
  offForm.set('op', 'channel-toggle');
  offForm.set('id', 'ch_toggle');
  const offRes = await call(offForm);
  assert.equal(offRes.status, 302);
  let config = await loadNotificationConfig(db);
  assert.equal(config.channels[0].enabled, false);

  const editForm = new FormData();
  editForm.set('op', 'channel-update');
  editForm.set('id', 'ch_toggle');
  editForm.set('type', 'bark');
  editForm.set('name', '改名 Bark');
  editForm.set('server', 'https://bark.example.com');
  editForm.set('deviceKey', '');
  await call(editForm);

  config = await loadNotificationConfig(db);
  assert.equal(config.channels[0].name, '改名 Bark');
  assert.equal(config.channels[0].enabled, false);
  assert.equal(config.channels[0].deviceKey, 'device-key');

  const onForm = new FormData();
  onForm.set('op', 'channel-toggle');
  onForm.set('id', 'ch_toggle');
  onForm.set('enabled', 'on');
  await call(onForm);
  config = await loadNotificationConfig(db);
  assert.equal(config.channels[0].enabled, true);
});
