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

/** 单个导入批次大小；EdgeOne KV 对并发写入较敏感，改为小批量顺序写 */
const BATCH = 5;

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

/** 读取一组键，尽力把 JSON 解析回对象；解析失败保留原始字符串 */
async function readValues(kv, keys) {
  const out = {};
  for (let i = 0; i < keys.length; i += BATCH) {
    const chunk = keys.slice(i, i + BATCH);
    const values = await Promise.all(
      chunk.map(async (key) => {
        try {
          return [key, await kv.get(key, 'text')];
        } catch {
          return [key, null];
        }
      })
    );
    for (const [key, raw] of values) {
      if (raw === null || raw === undefined) continue;
      try {
        const parsed = JSON.parse(raw);
        out[key] = stripNotificationSecrets(key, stripUserSecrets(key, parsed));
      } catch {
        out[key] = raw;
      }
    }
  }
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

/**
 * 导入备份。
 * - merge：写入备份中的键，保留备份之外的数据（默认）
 * - replace：先删除现有内容键再写入，等价于整站还原
 *
 * @param {any} db
 * @param {any} obj 备份对象
 * @param {{mode?: 'merge'|'replace'}} [options]
 */
export async function importBackup(db, obj, { mode = 'merge' } = {}) {
  validateBackup(obj);

  const entries = Object.entries(obj.data).filter(([k]) => isBackupKey(k));
  if (!entries.length) throw new Error('备份文件里没有可恢复的数据');

  const keys = entries.map(([k]) => k);
  const keySet = new Set(keys);
  // replace 会清理旧键：把现有键也纳入快照，避免清理过程中 KV 报错后
  // 旧数据被删了一半且无法回滚（EdgeOne KV 最终一致性/偶发错误）。
  const existingKeys = mode === 'replace' ? (await db.kv.listKeys()).filter(isBackupKey) : [];
  const snapshotKeys = new Set([...keys, ...existingKeys]);
  const snapshot = new Map();
  for (const key of snapshotKeys) {
    try {
      snapshot.set(key, await db.kv.get(key, 'text'));
    } catch {
      snapshot.set(key, null);
    }
  }

  // opt:installed 最后写，避免中途失败时站点被标记为“已安装但数据不全”
  const ordered = entries
    .filter(([k]) => k !== 'opt:installed')
    .concat(entries.filter(([k]) => k === 'opt:installed'));

  let written = 0;
  try {
    for (let i = 0; i < ordered.length; i += BATCH) {
      const chunk = ordered.slice(i, i + BATCH);
      for (const [key, value] of chunk) {
        let prepared = await mergeUserSecrets(db, key, value);
        prepared = await mergeNotificationSecrets(db, key, prepared);
        // 导出时所有值都经过 JSON.parse，字符串也必须以 JSON 字符串写回，
        // 否则 opt:title/theme 会变成裸文本，导致 getOptions 解析失败、全站 500。
        await db.kv.putJSON(key, prepared);
        written += 1;
      }
    }

    // 先写入成功，再清理旧键；删除失败只会留下冗余键，不会破坏现有站点
    if (mode === 'replace') {
      const existing = (await db.kv.listKeys()).filter(isBackupKey);
      for (const key of existing) {
        if (!keySet.has(key)) await db.kv.delete(key);
      }
    }

    return { written, mode };
  } catch (err) {
    for (const [key, raw] of snapshot) {
      try {
        if (raw === null || raw === undefined) await db.kv.delete(key);
        else await db.kv.put(key, raw);
      } catch {
        /* 回滚尽力而为 */
      }
    }
    throw err;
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