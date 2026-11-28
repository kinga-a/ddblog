/**
 * 重置或创建管理员账号（本地 SQLite 与 Edge KV 共用）。
 *
 * 用途：
 * 1. 备份已剔除 passwordHash / totpSecret，换机恢复后用它重新设置密码；
 * 2. 忘记密码时，在配置 ADMIN_RESET_TOKEN 后通过 /admin/reset 调用；
 * 3. 本地 scripts/reset-password.mjs 使用同一套字段逻辑。
 *
 * 行为：重建密码哈希、关闭两步验证、递增 sessionVersion 使旧会话失效，
 * 并清理该用户的会话、动态码使用记录与登录失败计数。
 */
import { hashPassword } from './password.js';

export async function resetOrCreateAdmin(db, { name = 'admin', password, mail = '' } = {}) {
  const username = String(name || 'admin').trim() || 'admin';
  let user = await db.getUserByName(username);
  const nextVersion = (Number(user?.sessionVersion) || 0) + 1;

  if (!user) {
    user = await db.createUser({
      name: username,
      mail: mail || `${username}@ddblog.local`,
      password,
      screenName: username,
      group: 'administrator',
    });
    await db.updateUser(user.uid, {
      sessionVersion: nextVersion,
      totpEnabled: false,
      totpSecret: null,
    });
  } else {
    await db.updateUser(user.uid, {
      passwordHash: await hashPassword(password),
      sessionVersion: nextVersion,
      totpEnabled: false,
      totpSecret: null,
    });
  }

  const uid = Number(user.uid);
  const sessionKeys = await db.kv.listKeys('sess:');
  for (const key of sessionKeys) {
    try {
      const sess = await db.kv.getJSON(key);
      if (Number(sess?.uid) === uid) await db.kv.delete(key);
    } catch {
      /* 跳过损坏会话 */
    }
  }
  await db.kv.delete(`totp_used:${uid}`);
  for (const key of await db.kv.listKeys('login_fail')) {
    await db.kv.delete(key);
  }
  return await db.getUser(uid);
}