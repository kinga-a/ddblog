/**
 * 站点备份 / 恢复
 *
 * 备份内容 = KV 中与站点内容相关的键值（文章、页面、分类、标签、评论、索引、
 * 统计、附件元数据、站点配置、用户）。会话、登录限流、WebDAV 凭据不进入备份，
 * 避免把旧登录态或第三方密码带到别的环境。
 *
 * 附件二进制在 Blob / KV 中，体积可能远超边缘函数的请求与内存上限，
 * 因此只备份 `file:meta:*` 元数据，恢复后附件记录仍在，二进制需另行迁移。
 */
import { CONFIG } from './config.js';
import { NOTIFY_CONFIG_KEY } from './notifications.js';

const NOTIFY_BACKUP_KEY = `opt:${NOTIFY_CONFIG_KEY}`;

export const BACKUP_FORMAT = '5iblog-backup';
export const BACKUP_VERSION = 1;
/** 兼容旧版本备份（主题迁移前） */
const LEGACY_BACKUP_FORMATS = new Set(['typecho-edge-backup']);

/** 参与备份的键前缀 */
export const BACKUP_PREFIXES = [
  'opt:',
  'user:',
  'usern:',
  'userm:',
  'post:',
  'meta:',
  'cmt:',
  'idx:',
  'stat:',
  'file:meta:',
];

/** 导出读取并发；KV 包装层会复用请求级缓存并限制并发。 */
const READ_CONCURRENCY = 32;
/** 导入准备批次；底层 PG/SQLite 还会按请求体或事务再次分块。 */
const WRITE_CHUNK = 50;

/** 明确排除的键（第三方凭据、WebDAV 密码、自动备份运行状态/锁） */
const EXCLUDED_KEYS = new Set(['opt:backup:webdav', 'opt:backup:webdav-state']);

export function isBackupKey(key) {
  if (typeof key !== 'string' || EXCLUDED_KEYS.has(key)) return false;
  return BACKUP_PREFIXES.some((p) => key.startsWith(p));
}

/** 导出时剔除用户凭据，避免备份泄露密码哈希与可直接生成动态码的 TOTP 密钥 */
function stripUserSecrets(key, value) {
  if (!key.startsWith('user:') || !value || typeof value !== 'object') return value;
  const out = { ...value };
  let stripped = false;
  if ('passwordHash' in out) {
    delete out.passwordHash;
    stripped = true;
  }
  if ('totpSecret' in out) {
    delete out.totpSecret;
    stripped = true;
  }
  if (stripped) out.credentialsStripped = true;
  return out;
}

/** 导出消息通知配置时移除 Webhook 签名密钥和 Bark Device Key。 */
function stripNotificationSecrets(key, value) {
  if (key !== NOTIFY_BACKUP_KEY || !value || typeof value !== 'object' || !Array.isArray(value.channels)) {
    return value;
  }
  let stripped = false;
  const channels = value.channels.map((channel) => {
    if (!channel || typeof channel !== 'object') return channel;
    const out = { ...channel };
    if (out.secret) {
      delete out.secret;
      out.secretStripped = true;
      stripped = true;
    }
    if (out.deviceKey) {
      delete out.deviceKey;
      out.deviceKeyStripped = true;
      stripped = true;
    }
    return out;
  });
  return stripped ? { ...value, channels, credentialsStripped: true } : value;
}

/** 导入时忽略备份中的凭据，改用本机现有凭据（防止恶意备份覆盖登录凭据） */
async function mergeUserSecrets(db, key, value) {
  if (!key.startsWith('user:') || !value || typeof value !== 'object') return value;
  const existing =
    typeof db.getUser === 'function' && value.uid !== undefined && value.uid !== null
      ? await db.getUser(value.uid)
      : null;
  const out = { ...value };
  delete out.credentialsStripped;
  if (existing?.passwordHash) out.passwordHash = existing.passwordHash;
  else delete out.passwordHash;
  if (existing?.totpEnabled && existing?.totpSecret) {
    out.totpEnabled = true;
    out.totpSecret = existing.totpSecret;
  } else {
    out.totpEnabled = false;
    delete out.totpSecret;
  }
  return out;
}

/** 恢复通知配置时，按渠道 ID 保留本机已有密钥，避免备份文件携带第三方凭据。 */
async function mergeNotificationSecrets(db, key, value) {
  if (key !== NOTIFY_BACKUP_KEY || !value || typeof value !== 'object' || !Array.isArray(value.channels)) {
    return value;
  }
  let existing = null;
  try {
    const raw = await db.kv.get(key, 'text');
    existing = typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch {
    existing = null;
  }
  const oldChannels = new Map(
    Array.isArray(existing?.channels) ? existing.channels.map((channel) => [channel.id, channel]) : []
  );
  const channels = value.channels.map((channel) => {
    if (!channel || typeof channel !== 'object') return channel;
    const out = { ...channel };
    delete out.secretStripped;
    delete out.deviceKeyStripped;
    const old = oldChannels.get(out.id);
    if (old) {
      if (!out.secret && old.secret) out.secret = old.secret;
      if (!out.deviceKey && old.deviceKey) out.deviceKey = old.deviceKey;
    }
    return out;
  });
  const out = { ...value, channels };
  delete out.credentialsStripped;
  return out;
}

/** 受限并发读取键值，尽力把 JSON 解析回对象；解析失败保留原始字符串 */
async function readValues(kv, keys) {
  const out = {};
  let nextIndex = 0;
  const workers = Array.from({ length: Math.min(READ_CONCURRENCY, keys.length) }, async () => {
    while (nextIndex < keys.length) {
      const key = keys[nextIndex];
      nextIndex += 1;
      let raw;
      try {
        raw = await kv.get(key, 'text');
      } catch {
        raw = null;
      }
      if (raw === null || raw === undefined) continue;
      try {
        const parsed = JSON.parse(raw);
        out[key] = stripNotificationSecrets(key, stripUserSecrets(key, parsed));
      } catch {
        out[key] = raw;
      }
    }
  });
  await Promise.all(workers);
  return out;
}

/**
 * 生成备份对象。
 * @param {any} db
 * @param {{title?: string, description?: string, primaryUrl?: string}} [meta]
 */
export async function exportBackup(db, meta = {}) {
  const allKeys = await db.kv.listKeys();
  const keys = allKeys.filter(isBackupKey).sort();
  const data = await readValues(db.kv, keys);

  const posts = Object.keys(data).filter((k) => k.startsWith('post:')).length;
  const pages = Object.entries(data).filter(([k, v]) => k.startsWith('post:') && v && v.type === 'page').length;
  const comments = Object.keys(data).filter((k) => k.startsWith('cmt:')).length;
  const attachments = Object.keys(data).filter((k) => k.startsWith('file:meta:')).length;

  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    createdAt: Math.floor(Date.now() / 1000),
    app: { name: '5iblog', version: CONFIG.VERSION },
    site: {
      title: meta.title || '',
      description: meta.description || '',
      url: meta.primaryUrl || '',
    },
    counts: { keys: keys.length, posts, pages, comments, attachments },
    data,
  };
}

/** 校验备份对象，返回版本号 */
export function validateBackup(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new Error('备份文件不是合法的 JSON 对象');
  }
  if (obj.format !== BACKUP_FORMAT && !LEGACY_BACKUP_FORMATS.has(obj.format)) {
    throw new Error('不是 5iblog 的备份文件（format 不匹配）');
  }
  const version = Number(obj.version);
  if (!Number.isFinite(version) || version < 1) {
    throw new Error('备份文件缺少有效的 version');
  }
  if (version > BACKUP_VERSION) {
    throw new Error(`备份版本 v${version} 高于当前支持的 v${BACKUP_VERSION}`);
  }
  if (!obj.data || typeof obj.data !== 'object' || Array.isArray(obj.data)) {
    throw new Error('备份文件缺少 data 内容');
  }
  return version;
}

/** 统计备份里会被采用的有效键 */
export function countBackupEntries(obj) {
  return Object.keys(obj.data || {}).filter(isBackupKey).length;
}

async function prepareImportEntry(db, key, value) {
  let prepared = await mergeUserSecrets(db, key, value);
  prepared = await mergeNotificationSecrets(db, key, prepared);
  return [key, prepared];
}

async function writeImportEntries(kv, entries) {
  if (!entries.length) return;
  if (typeof kv.putBatch === 'function') {
    await kv.putBatch(entries);
    return;
  }
  for (const [key, value] of entries) {
    // 字符串也必须按 JSON 写回，否则 getOptions 等读取路径会解析失败。
    await kv.putJSON(key, value);
  }
}

async function deleteImportKeys(kv, keys) {
  if (!keys.length) return;
  if (typeof kv.deleteBatch === 'function') {
    await kv.deleteBatch(keys);
    return;
  }
  for (const key of keys) await kv.delete(key);
}

/**
 * 导入备份。
 * - merge：写入备份中的键，保留备份之外的数据（默认）
 * - replace：备份数据全部写成功后，删除不属于备份的旧内容键
 *
 * 写入按主键 upsert，失败后可使用同一备份幂等重试；opt:installed 单独最后写入，
 * 避免中途失败时安装锁提前关闭。这里不再为所有键做恢复前快照：PG 上全量 GET
 * 快照会让一次导入产生约 2N 次串行 Data API 请求，且跨 KV/SQLite/PG 也无法
 * 提供真正的原子回滚。
 *
 * @param {any} db
 * @param {any} obj 备份对象
 * @param {{mode?: 'merge'|'replace'}} [options]
 */
export async function importBackup(db, obj, { mode = 'merge' } = {}) {
  validateBackup(obj);

  const entries = Object.entries(obj.data).filter(([key]) => isBackupKey(key));
  if (!entries.length) throw new Error('备份文件里没有可恢复的数据');

  const keySet = new Set(entries.map(([key]) => key));
  const installedIndex = entries.findIndex(([key]) => key === 'opt:installed');
  const installedEntry = installedIndex >= 0 ? entries[installedIndex] : null;
  const dataEntries = entries.filter(([key]) => key !== 'opt:installed');

  let written = 0;
  try {
    for (let i = 0; i < dataEntries.length; i += WRITE_CHUNK) {
      const chunk = dataEntries.slice(i, i + WRITE_CHUNK);
      const prepared = await Promise.all(
        chunk.map(([key, value]) => prepareImportEntry(db, key, value)),
      );
      await writeImportEntries(db.kv, prepared);
      written += prepared.length;
    }

    // 先写入成功，再清理旧键；删除失败只会留下冗余键，不会破坏已恢复数据。
    if (mode === 'replace') {
      const existingKeys = (await db.kv.listKeys()).filter(isBackupKey);
      const extraKeys = existingKeys.filter((key) => !keySet.has(key));
      await deleteImportKeys(db.kv, extraKeys);
    }

    // 安装标记必须在所有数据和 replace 清理完成后单独写入。
    if (installedEntry) {
      const prepared = await prepareImportEntry(db, installedEntry[0], installedEntry[1]);
      await writeImportEntries(db.kv, [prepared]);
      written += 1;
    }

    return { written, mode };
  } catch (err) {
    throw new Error(
      `备份恢复中断，已成功写入约 ${written}/${entries.length} 项；` +
      `请根据下方错误处理后使用同一备份重试。原因：${err.message || err}`,
      { cause: err },
    );
  }
}

/** 备份文件名：5iblog-20261108-224500.json */
export function backupFileName(now = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return (
    `5iblog-${now.getUTCFullYear()}${p(now.getUTCMonth() + 1)}${p(now.getUTCDate())}` +
    `-${p(now.getUTCHours())}${p(now.getUTCMinutes())}${p(now.getUTCSeconds())}.json`
  );
}