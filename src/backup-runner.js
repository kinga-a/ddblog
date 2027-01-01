/**
 * WebDAV 备份执行服务 —— 后台“立即备份”与外部 Cron 共用同一套逻辑与同一把锁。
 *
 * 状态与配置分离：
 *   opt:backup:webdav        连接 + 调度配置（表单保存会整体重写）
 *   opt:backup:webdav-state  运行状态（上次结果/下次时间/持久化锁）
 * 两者都不进入备份导出（见 backup.js EXCLUDED_KEYS）。
 *
 * 锁说明：EdgeOne KV 没有条件写/CAS，“读 state → 判断 → 写 state”存在极小
 * 竞态窗口，这里是带 owner + TTL 的最佳努力锁；配合外部 Cron 重试 0 次、
 * 5–15 分钟轮询，足以覆盖平台重试/多实例并发。SQLite/PG 后续可升级为事务锁。
 */
import { normalizeConfig, listBackups, putBackup, deleteBackup } from './webdav.js';
import { exportBackup, backupFileName } from './backup.js';
import { encryptBackup } from './backup-crypto.js';
import { normalizeSchedule, evaluateSchedule, nextRunAt, RETRY_BACKOFF_MS } from './backup-schedule.js';
import { credentialSecret, resolveSecret } from './backup-secrets.js';
import { dispatchNotification } from './notifications.js';

export const STATE_OPTION = 'backup:webdav-state';
export const LOCK_TTL_MS = 5 * 60 * 1000;
const NEXT_RUN_DRIFT_MS = 60 * 1000;

/** 只清理本程序生成的备份文件名，避免误删目录里用户自己的 JSON */
export const AUTO_BACKUP_FILE_RE = /^(?:ddblog|5iblog)-\d{8}-\d{6}(?:-[a-f0-9]{4,12})?\.json$/i;

function randomHex(bytes) {
  const buf = globalThis.crypto.getRandomValues(new Uint8Array(bytes));
  return [...buf].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** 带随机后缀的备份文件名，避免同秒重试/并发互相覆盖 */
export function autoBackupFileName(now = Date.now()) {
  return backupFileName(new Date(now)).replace(/\.json$/, `-${randomHex(4)}.json`);
}

/**
 * 尽力发送备份通知：复用消息通知渠道与事件开关。
 * 通知失败绝不影响备份结果；dispatchNotification 内部已吞掉渠道异常并带超时，
 * 这里再包一层兜底。await 保证 Cron/手动两种上下文都能在响应前发完。
 */
async function notifyBackup(db, env, meta, event, payload) {
  try {
    await dispatchNotification(db, event, payload, {
      env,
      siteUrl: meta.primaryUrl || '',
      siteName: meta.title || '',
    });
  } catch { /* 通知失败不影响备份 */ }
}

/**
 * 读取并解析 WebDAV 配置（含解密凭据）。
 * 返回 null 表示尚未配置或连接配置非法；secretError 单独携带解密失败原因。
 */
export async function loadBackupSettings(db, env) {
  const raw = await db.getOption('backup:webdav');
  if (!raw || typeof raw !== 'object' || !raw.url) return null;

  const secret = credentialSecret(env);
  const storedPassword = raw.passwordEnc ?? raw.password ?? '';
  const storedBackupPassword = raw.backupPasswordEnc ?? raw.backupPassword ?? '';
  let password = '';
  let backupPassword = '';
  let secretError = '';
  try {
    password = await resolveSecret(storedPassword, secret);
    backupPassword = await resolveSecret(storedBackupPassword, secret);
  } catch (e) {
    secretError = e && e.message ? e.message : String(e);
  }

  let conn = null;
  try {
    conn = normalizeConfig({ ...raw, password, backupPassword });
  } catch {
    return null;
  }

  const tz = Number(await db.getOption('timezone', '8'));
  const schedule = normalizeSchedule(raw.schedule, Number.isFinite(tz) ? tz : 8);
  return {
    conn,
    schedule,
    cleanupEnabled: raw.cleanupEnabled !== false,
    hasPassword: !!storedPassword,
    hasBackupPassword: !!storedBackupPassword,
    secretError,
    raw,
  };
}

async function readState(db) {
  const st = await db.getOption(STATE_OPTION);
  return st && typeof st === 'object' ? st : {};
}

/** 锁到期时间：epoch 毫秒（兼容 ISO 字符串） */
function lockExpiry(lock) {
  const n = Number(lock.expiresAt);
  return Number.isFinite(n) && n > 0 ? n : Date.parse(lock.expiresAt) || 0;
}

/** 只有 owner 匹配（或锁已过期/不存在）才允许写最终状态，防止旧实例覆盖新锁 */
function canFinalize(fresh, owner, now) {
  const lock = fresh.lock;
  if (!lock) return true;
  if (lock.owner === owner) return true;
  return lockExpiry(lock) <= now;
}

/**
 * 执行一次备份检查/备份。
 *
 * @param {object} args
 * @param {object} args.db
 * @param {object} [args.env]
 * @param {object} [args.meta]    备份 meta（站点标题等）
 * @param {string} [args.reason]  schedule | manual | force
 * @param {boolean} [args.force]  跳过周期判断（不跳过锁）
 * @param {number} [args.now]
 * @returns {Promise<object>} { ok, skipped?, fileName?, nextRunAt?, error?, status?, stateWarning? }
 */
export async function runWebdavBackup({ db, env, meta = {}, reason = 'schedule', force = false, now = Date.now() }) {
  const settings = await loadBackupSettings(db, env);
  if (!settings) return { ok: false, status: 400, error: '尚未配置 WebDAV，请先在后台保存配置' };
  if (settings.secretError) return { ok: false, status: 422, error: settings.secretError };

  const { conn, schedule, cleanupEnabled } = settings;
  const state = await readState(db);

  // ---- 周期判断（手动/强制触发跳过） ----
  const forced = force || reason === 'manual' || reason === 'force';
  const ev = evaluateSchedule({ schedule, state, now, force: forced });
  if (!ev.due) {
    // 跳过时也校准 nextRunAt，避免后台长期显示旧计划；差值小于 60s 不写，减少 KV 写入
    const stored = Number(state.nextRunAt) || 0;
    if (Math.abs(stored - ev.nextRunAt) > NEXT_RUN_DRIFT_MS) {
      try {
        await db.setOption(STATE_OPTION, { ...state, nextRunAt: ev.nextRunAt });
      } catch { /* 状态写失败不影响本次判断 */ }
    }
    return { ok: true, skipped: ev.reason, nextRunAt: ev.nextRunAt };
  }

  // ---- 持久化锁（force 也不能绕过） ----
  const lock = state.lock;
  if (lock && lockExpiry(lock) > now) {
    return { ok: true, skipped: 'locked', nextRunAt: Number(state.nextRunAt) || ev.nextRunAt };
  }
  const owner = randomHex(8);
  try {
    await db.setOption(STATE_OPTION, {
      ...state,
      lock: { owner, reason, acquiredAt: now, expiresAt: now + LOCK_TTL_MS },
    });
  } catch (e) {
    return { ok: false, status: 422, error: `写入备份锁失败：${e?.message || e}` };
  }

  let fileName = '';
  try {
    const backup = await exportBackup(db, meta);
    const payload = conn.backupPassword ? await encryptBackup(backup, conn.backupPassword) : backup;
    fileName = autoBackupFileName(now);
    await putBackup(conn, fileName, JSON.stringify(payload));
    // 上传成功即通知（含后续状态写失败的 stateWarning 情形）；默认关闭，按事件开关决定是否外发
    await notifyBackup(db, env, meta, 'backup_success', {
      fileName,
      trigger: reason,
      counts: backup.counts || {},
    });

    // ---- 保留清理：只删程序生成的文件；清理失败不算备份失败 ----
    let lastCleanup = { at: Date.now(), removed: 0, error: '' };
    if (cleanupEnabled) {
      try {
        const files = await listBackups(conn);
        const own = files.filter((f) => AUTO_BACKUP_FILE_RE.test(f.name));
        let removed = 0;
        for (const f of own.slice(conn.keep)) {
          await deleteBackup(conn, f.name);
          removed += 1;
        }
        lastCleanup = { at: Date.now(), removed, error: '' };
      } catch (e) {
        lastCleanup = { at: Date.now(), removed: 0, error: String(e?.message || e).slice(0, 120) };
      }
    }

    const finishedAt = Date.now();
    const successState = {
      lastStatus: 'ok',
      lastAttemptAt: now,
      lastSuccessAt: finishedAt,
      lastFileName: fileName,
      lastError: '',
      lastSlot: ev.slot || `${reason}:${now}`,
      lastScheduledAt: ev.scheduledAt || now,
      nextRunAt: nextRunAt(schedule, finishedAt, finishedAt),
      nextRetryAt: 0,
      trigger: reason,
      lastCleanup,
      lock: null,
    };
    try {
      const fresh = await readState(db);
      if (canFinalize(fresh, owner, finishedAt)) {
        await db.setOption(STATE_OPTION, { ...fresh, ...successState });
      }
    } catch (e) {
      // 上传已成功但状态写失败：不能报“失败”，否则下一轮会重复上传
      console.error('[backup] 上传成功但状态写入失败:', fileName, e?.message || e);
      return { ok: true, fileName, stateWarning: '备份已上传，但运行状态写入失败，请查看服务端日志' };
    }
    return { ok: true, fileName, nextRunAt: successState.nextRunAt, cleanupError: lastCleanup.error || undefined };
  } catch (e) {
    const message = String(e?.message || e).slice(0, 160);
    const failedAt = Date.now();
    try {
      const fresh = await readState(db);
      if (canFinalize(fresh, owner, failedAt)) {
        await db.setOption(STATE_OPTION, {
          ...fresh,
          lastStatus: 'error',
          lastAttemptAt: now,
          lastError: message,
          nextRetryAt: failedAt + RETRY_BACKOFF_MS,
          trigger: reason,
          lock: null,
        });
      }
    } catch (stateErr) {
      console.error('[backup] 失败状态写入失败:', stateErr?.message || stateErr);
    }
    // 备份执行失败通知（默认开启）；skipped/未配置等前置返回不触发
    await notifyBackup(db, env, meta, 'backup_failed', { error: message, trigger: reason });
    console.error('[backup] 备份执行失败:', message);
    return { ok: false, status: 422, error: message };
  }
}
