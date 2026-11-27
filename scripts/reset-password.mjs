#!/usr/bin/env node
/**
 * 重置管理员密码（本地 SQLite 部署，尤其用于换机恢复备份后）
 *
 * 背景：备份文件已剔除 passwordHash 与 totpSecret。恢复到一个空站点后，
 * 数据库里没有可用凭据，无法登录后台，用本脚本重置。
 *
 * 用法：
 *   node --experimental-sqlite scripts/reset-password.mjs --list
 *   node --experimental-sqlite scripts/reset-password.mjs --user admin
 *   node --experimental-sqlite scripts/reset-password.mjs --user admin --password '新的强密码'
 *
 * 可选环境变量：DB_PATH（默认 ../data/blog.sqlite）
 * 说明：默认同时关闭该账号的两步验证并注销其全部旧会话；加 --keep-totp 可保留。
 */
import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashPassword } from '../src/auth/password.js';

const args = process.argv.slice(2);
const has = (name) => args.includes(`--${name}`);
const valueOf = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

if (has('help') || has('h')) {
  console.log(`用法：
  node --experimental-sqlite scripts/reset-password.mjs --list
  node --experimental-sqlite scripts/reset-password.mjs --user admin [--password 新密码] [--keep-totp]`);
  process.exit(0);
}

const dbPath = process.env.DB_PATH || resolve(dirname(fileURLToPath(import.meta.url)), '../data/blog.sqlite');
let db;
try {
  db = new DatabaseSync(dbPath);
} catch (e) {
  console.error(`无法打开数据库：${dbPath}\n${e.message}\n请先启动一次站点生成数据库，或设置 DB_PATH。`);
  process.exit(1);
}

const kv = {
  get: (key) => db.prepare('SELECT value FROM kv WHERE key = ?').get(key)?.value ?? null,
  put: (key, value) =>
    db
      .prepare(
        `INSERT INTO kv(key,value,updated_at) VALUES(?,?,?)
         ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`
      )
      .run(key, value, Date.now()),
  del: (key) => db.prepare('DELETE FROM kv WHERE key = ?').run(key),
  list: (prefix) =>
    db
      .prepare('SELECT key FROM kv WHERE key >= ? AND key < ? ORDER BY key')
      .all(prefix, `${prefix}\uffff`)
      .map((r) => r.key),
};

function listUsers() {
  const keys = kv.list('user:');
  if (!keys.length) {
    console.log('数据库中没有用户。');
    return;
  }
  for (const key of keys) {
    try {
      const u = JSON.parse(kv.get(key));
      console.log(`- ${u.name} (uid=${u.uid}, mail=${u.mail || '-'}, 2FA=${u.totpEnabled ? '开启' : '关闭'})`);
    } catch {
      /* 忽略损坏条目 */
    }
  }
}

if (has('list')) {
  listUsers();
  db.close();
  process.exit(0);
}

const name = valueOf('user') || 'admin';
const uid = kv.get(`usern:${encodeURIComponent(name)}`);
if (!uid) {
  console.error(`未找到用户：${name}`);
  listUsers();
  db.close();
  process.exit(1);
}

const user = JSON.parse(kv.get(`user:${uid}`));
let password = valueOf('password');
let generated = false;
if (!password) {
  password = randomBytes(9).toString('base64url');
  generated = true;
}
if (password.length < 8) {
  console.error('密码至少 8 位。');
  db.close();
  process.exit(1);
}

user.passwordHash = await hashPassword(password);
user.sessionVersion = (Number(user.sessionVersion) || 0) + 1;
if (!has('keep-totp')) {
  user.totpEnabled = false;
  user.totpSecret = null;
}
kv.put(`user:${uid}`, JSON.stringify(user));

let sessions = 0;
for (const key of kv.list('sess:')) {
  try {
    if (JSON.parse(kv.get(key))?.uid === uid) {
      kv.del(key);
      sessions += 1;
    }
  } catch {
    /* 跳过损坏会话 */
  }
}

console.log(`已重置 ${name} 的密码${has('keep-totp') ? '' : '，并关闭两步验证'}。`);
if (generated) console.log(`临时密码（只显示一次）：${password}`);
console.log(`已注销 ${sessions} 个旧会话。请立即登录后台并修改密码。`);
db.close();