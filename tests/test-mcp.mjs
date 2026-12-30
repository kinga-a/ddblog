/**
 * MCP 协议回归：真实走 HTTP /mcp，而不是只检查后台卡片
 * 运行：node test-mcp.mjs
 */
import assert from 'node:assert';

process.env.LOG_LEVEL ||= 'off';

class MockKV {
  constructor() { this.map = new Map(); }
  async get(key, opts) {
    const v = this.map.get(key);
    if (v === undefined) return null;
    const type = typeof opts === 'string' ? opts : opts?.type || 'text';
    if (type === 'json') { try { return JSON.parse(v); } catch { return null; } }
    return v;
  }
  async put(key, value) { this.map.set(key, String(value)); }
  async delete(key) { this.map.delete(key); }
  async list({ prefix = '', limit = 256 } = {}) {
    const keys = [...this.map.keys()].filter((k) => k.startsWith(prefix)).sort();
    return { keys: keys.slice(0, limit).map((key) => ({ key })), complete: true, cursor: null };
  }
}
globalThis.BLOG_KV = new MockKV();

const { default: onRequest } = await import('../src/main.js');
const TOKEN = 'mcp_' + 'a1b2c3d4'.repeat(6);
const RESTRICTED_TOKEN = 'mcp_' + 'b2c3d4e5'.repeat(6);
let cookie = '';

async function call(method, path, { form } = {}) {
  const headers = {};
  if (cookie) headers.Cookie = cookie;
  let body;
  if (form) {
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
    body = new URLSearchParams(form).toString();
  }
  const res = await onRequest({
    request: new Request(`https://blog.example.com${path}`, { method, headers, body, redirect: 'manual' }),
    env: {}, params: {}, waitUntil: () => {},
  });
  const sc = res.headers.get('Set-Cookie');
  if (sc && sc.split(';')[0] !== cookie) cookie = sc.split(';')[0];
  return res;
}

async function mcp(message, token = TOKEN) {
  return onRequest({
    request: new Request('https://blog.example.com/mcp', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(message),
    }),
    env: {}, params: {}, waitUntil: () => {},
  });
}

const results = [];
const test = async (name, fn) => {
  try { await fn(); results.push(`✓ ${name}`); }
  catch (e) { results.push(`✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};

const install = await call('POST', '/install', {
  form: { title: 'T', description: 'd', name: 'admin', mail: 'admin@test.com', password: 'password123', password2: 'password123' },
});
assert.equal(install.status, 302);
const login = await call('POST', '/admin/login', { form: { name: 'admin', password: 'password123', step: 'password' } });
assert.equal(login.status, 302);

const add = await call('POST', '/admin/security', {
  form: { op: 'mcp-add', name: '协议测试', remark: '', enabled: 'on', token: TOKEN },
});
assert.equal(add.status, 302);

await test('未授权 MCP 请求返回 401', async () => {
  const res = await mcp({ jsonrpc: '2.0', id: 1, method: 'ping' }, 'mcp_wrong');
  assert.equal(res.status, 401);
});

await test('initialize / tools/list 正常', async () => {
  const init = await mcp({
    jsonrpc: '2.0', id: 1, method: 'initialize',
    params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1' } },
  });
  const initBody = await init.json();
  assert.equal(init.status, 200);
  assert.equal(initBody.result.serverInfo.name, '5iblog-mcp');

  const list = await mcp({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  const listBody = await list.json();
  const names = listBody.result.tools.map((t) => t.name);
  for (const name of ['list_posts', 'get_post', 'create_post', 'update_post', 'delete_post', 'list_comments', 'list_media']) {
    assert.ok(names.includes(name), `缺少工具 ${name}`);
  }
});

await test('list_posts / create_post / get_post / delete_post 正常', async () => {
  const list = await (await mcp({
    jsonrpc: '2.0', id: 3, method: 'tools/call',
    params: { name: 'list_posts', arguments: { pageSize: 5 } },
  })).json();
  const listed = JSON.parse(list.result.content[0].text);
  assert.ok(Array.isArray(listed.items) && listed.items.length >= 1);

  const created = await (await mcp({
    jsonrpc: '2.0', id: 4, method: 'tools/call',
    params: { name: 'create_post', arguments: { title: 'MCP 测试文章', text: 'MCP 正文', status: 'publish' } },
  })).json();
  const post = JSON.parse(created.result.content[0].text);
  const cid = post.cid || post.row?.cid || post.data?.cid;
  assert.ok(cid, `create_post 未返回 cid：${created.result.content[0].text}`);

  const got = await (await mcp({
    jsonrpc: '2.0', id: 5, method: 'tools/call',
    params: { name: 'get_post', arguments: { cid } },
  })).json();
  assert.ok(got.result.content[0].text.includes('MCP 测试文章'));

  const deleted = await (await mcp({
    jsonrpc: '2.0', id: 6, method: 'tools/call',
    params: { name: 'delete_post', arguments: { cid } },
  })).json();
  assert.ok(deleted.result, 'delete_post 应返回结果');
});

await test('后台 MCP 表单提供分组权限勾选，新令牌默认只读', async () => {
  const res = await call('GET', '/admin/security');
  const html = await res.text();
  assert.equal(res.status, 200);
  const addStart = html.indexOf('id="mcp-add-form"');
  const addEnd = html.indexOf('</form>', addStart);
  const addForm = html.slice(addStart, addEnd);
  for (const needle of [
    'MCP 权限',
    'data-mcp-perms',
    'data-mcp-group-all',
    'value="list_posts" checked',
    'value="create_post"',
    'data-mcp-preset="read"',
  ]) {
    assert.ok(addForm.includes(needle), `新增令牌表单缺少 ${needle}`);
  }
  assert.ok(!addForm.includes('value="create_post" checked'), '写工具不应默认勾选');
});

await test('自定义 Token 只能列出和调用已授权工具', async () => {
  const addRestricted = await call('POST', '/admin/security', {
    form: {
      op: 'mcp-add',
      name: '只读权限测试',
      remark: '',
      enabled: 'on',
      token: RESTRICTED_TOKEN,
      perms_present: '1',
      perm_mode: 'custom',
      perms: 'list_posts',
    },
  });
  assert.equal(addRestricted.status, 302);

  const list = await mcp({ jsonrpc: '2.0', id: 20, method: 'tools/list' }, RESTRICTED_TOKEN);
  const body = await list.json();
  assert.deepEqual(body.result.tools.map((tool) => tool.name), ['list_posts']);

  const allowed = await mcp({
    jsonrpc: '2.0',
    id: 21,
    method: 'tools/call',
    params: { name: 'list_posts', arguments: { pageSize: 1 } },
  }, RESTRICTED_TOKEN);
  const allowedBody = await allowed.json();
  assert.ok(allowedBody.result, '已授权工具应可调用');

  const denied = await mcp({
    jsonrpc: '2.0',
    id: 22,
    method: 'tools/call',
    params: { name: 'create_post', arguments: { title: '不应创建', text: 'x' } },
  }, RESTRICTED_TOKEN);
  const deniedBody = await denied.json();
  assert.equal(deniedBody.error.code, -32003);
});

await test('后台可把 Token 权限切换为全部或空权限', async () => {
  const servers = JSON.parse(globalThis.BLOG_KV.map.get('opt:mcp:list'));
  const target = servers.find((server) => server.name === '只读权限测试');
  assert.ok(target?.id, '应找到权限测试 Token');

  const setAll = await call('POST', '/admin/security', {
    form: {
      op: 'mcp-update',
      id: target.id,
      name: target.name,
      remark: '',
      enabled: 'on',
      token: '',
      perms_present: '1',
      perm_mode: 'all',
    },
  });
  assert.equal(setAll.status, 302);

  const allPage = await call('GET', '/admin/security');
  const allHtml = await allPage.text();
  const allDialogStart = allHtml.indexOf(`data-mcp-dialog="${target.id}"`);
  const allDialogEnd = allHtml.indexOf('</dialog>', allDialogStart);
  const allDialog = allHtml.slice(allDialogStart, allDialogEnd);
  assert.match(allDialog, /data-mcp-perm-panel[^>]*\bhidden\b/, '全部权限时应隐藏细粒度工具树');

  const allList = await mcp({ jsonrpc: '2.0', id: 30, method: 'tools/list' }, RESTRICTED_TOKEN);
  const allBody = await allList.json();
  assert.ok(allBody.result.tools.some((tool) => tool.name === 'create_post'));

  const setNone = await call('POST', '/admin/security', {
    form: {
      op: 'mcp-update',
      id: target.id,
      name: target.name,
      remark: '',
      enabled: 'on',
      token: '',
      perms_present: '1',
      perm_mode: 'custom',
    },
  });
  assert.equal(setNone.status, 302);

  const emptyList = await mcp({ jsonrpc: '2.0', id: 31, method: 'tools/list' }, RESTRICTED_TOKEN);
  const emptyBody = await emptyList.json();
  assert.deepEqual(emptyBody.result.tools, []);

  const denied = await mcp({
    jsonrpc: '2.0',
    id: 32,
    method: 'tools/call',
    params: { name: 'list_posts', arguments: {} },
  }, RESTRICTED_TOKEN);
  const deniedBody = await denied.json();
  assert.equal(deniedBody.error.code, -32003);
});

console.log(results.join('\n'));
console.log(`\n${results.filter((r) => r.startsWith('✓')).length} / ${results.length} 通过`);