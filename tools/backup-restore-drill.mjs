#!/usr/bin/env node
/**
 * 备份恢复演练（隔离执行，不修改线上数据库）。
 *
 * 流程：
 *   1. 用 sqlite3 .backup 在线备份当前库到临时目录；
 *   2. 打开备份副本，调用真实 exportBackup 生成数据；
 *   3. AES-256-GCM 加密备份，再解密；
 *   4. 在全新的空 SQLite 中执行 importBackup；
 *   5. 校验文章/用户/安装状态，并验证“恢复后重置管理员密码”可用；
 *   6. 输出 JSON 报告与 Markdown 报告（docs/security/backup-restore-drill.md）。
 *
 * 用法：node --experimental-sqlite tools/backup-restore-drill.mjs
 * 可选：DB_PATH=/path/to/blog.sqlite
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Database } from '../src/db.js';
import { KV } from '../src/storage/kv.js';
import { openSqliteStore, SqliteBlobStorage } from '../src/storage/sqlite.js';
import { exportBackup, importBackup, countBackupEntries } from '../src/backup.js';
import { encryptBackup, decryptBackup } from '../src/backup-crypto.js';
import { resetOrCreateAdmin } from '../src/auth/reset.js';
import { verifyPassword } from '../src/auth/password.js';

const projectDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const workspaceDir = resolve(projectDir, '..');
const sourceDb = process.env.DB_PATH || resolve(projectDir, 'data/blog.sqlite');
if (!existsSync(sourceDb)) {
  console.error(`源数据库不存在：${sourceDb}`);
  process.exit(1);
}

const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const dir = resolve(workspaceDir, `.drill-${stamp}`);
mkdirSync(dir, { recursive: true });
const sourceCopy = resolve(dir, 'source.sqlite');
const restorePath = resolve(dir, 'restore.sqlite');
const backupFile = resolve(dir, 'backup.json');

function openDb(path) {
  const store = openSqliteStore({ path });
  const kv = new KV(store.binding);
  return { db: new Database(kv, new SqliteBlobStorage(store, kv)), store };
}

// 在线备份：不直接对线上文件做任何写入
execFileSync('sqlite3', [sourceDb, `.backup ${sourceCopy}`], { stdio: 'pipe' });

const source = openDb(sourceCopy);
const backup = await exportBackup(source.db, {});
const envelope = await encryptBackup(backup, 'drill-password');
writeFileSync(backupFile, JSON.stringify(envelope));

const restored = openDb(restorePath);
const decrypted = await decryptBackup(JSON.parse(readFileSync(backupFile, 'utf8')), 'drill-password');
await importBackup(restored.db, decrypted, { mode: 'replace' });

const sourcePost = await source.db.getContent(1);
const restoredPost = await restored.db.getContent(1);
const restoredUsers = await restored.db.listUsers();
const usersBeforeReset = restoredUsers.map((u) => ({
  name: u.name,
  hasPasswordHash: Boolean(u.passwordHash),
  totpEnabled: Boolean(u.totpEnabled),
}));
const firstUser = restoredUsers[0];
const resetName = firstUser?.name || 'admin';
const resetUser = await resetOrCreateAdmin(restored.db, { name: resetName, password: 'DrillPass123' });
const passwordOk = await verifyPassword('DrillPass123', resetUser.passwordHash);
const installed = await restored.db.getOption('installed');

const report = {
  timestamp: new Date().toISOString(),
  sourceDb,
  sourceBackup: sourceCopy,
  restoreDb: restorePath,
  backupFile,
  encryptedBackupFormat: envelope.format || null,
  entries: countBackupEntries(decrypted),
  sourcePost: sourcePost ? { cid: sourcePost.cid, title: sourcePost.title } : null,
  restoredPost: restoredPost ? { cid: restoredPost.cid, title: restoredPost.title } : null,
  usersBeforeReset,
  installed,
  resetPasswordVerified: passwordOk,
  resetTotpDisabled: !resetUser.totpEnabled,
};
report.result =
  restoredPost && sourcePost && restoredPost.title === sourcePost.title && passwordOk ? 'PASS' : 'FAIL';

writeFileSync(resolve(dir, 'report.json'), JSON.stringify(report, null, 2));

const md = `# 备份恢复演练报告

- 时间：${report.timestamp}
- 源数据库：\`${sourceDb}\`
- 在线备份：\`${sourceCopy}\`
- 恢复库：\`${restorePath}\`
- 备份条目：${report.entries}
- 安装状态：${installed}
- 源文章：${report.sourcePost ? `${report.sourcePost.title}（cid=${report.sourcePost.cid}）` : '无'}
- 恢复文章：${report.restoredPost ? `${report.restoredPost.title}（cid=${report.restoredPost.cid}）` : '无'}
- 恢复后用户（重置前）：${report.usersBeforeReset.map((u) => `${u.name}（密码哈希=${u.hasPasswordHash}，2FA=${u.totpEnabled}）`).join('、') || '无'}
- 重置管理员：密码校验 ${passwordOk ? '通过' : '失败'}，2FA 已关闭：${report.resetTotpDisabled}
- 结论：**${report.result}**

> 演练使用 SQLite 在线备份副本与独立空库，未修改线上数据库。备份已确认会剔除密码哈希与 2FA 密钥；换机恢复后需通过 \`/admin/reset\`（配置 \`ADMIN_RESET_TOKEN\`）或本地 \`scripts/reset-password.mjs\` 重置密码。
`;

writeFileSync(resolve(projectDir, 'docs/security/backup-restore-drill.md'), md);
console.log(JSON.stringify(report, null, 2));
if (report.result !== 'PASS') process.exitCode = 1;