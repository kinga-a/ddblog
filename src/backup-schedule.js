/**
 * 自动备份调度 —— 纯函数模块，不访问存储/网络，便于单测。
 *
 * 设计要点（吸取 Notely 自动备份的经验）：
 * - 外部 Cron 只是“唤醒检查”，是否真正执行由这里判断；
 * - 时区用固定小时偏移（默认 +8 北京时间），不依赖运行时时区；
 * - 去重不只比较“日期槽位”，而是比较 lastSuccessAt 与本次 scheduledAt：
 *   当天把计划时间改晚后仍会按新时间补跑一次，改早则不会重复执行；
 * - 失败后进入 15 分钟退避，避免外部 Cron 每 5 分钟重复打 WebDAV。
 *
 * 所有时间一律使用 epoch 毫秒。
 */

export const DEFAULT_TZ_OFFSET = 8;
export const RETRY_BACKOFF_MS = 15 * 60 * 1000;

export const DEFAULT_SCHEDULE = Object.freeze({
  enabled: false,
  frequency: 'daily', // daily | weekly | monthly | interval
  time: '03:30',
  weekday: 1, // 1=周一 … 7=周日
  monthDay: 1, // 1–28，避开月末换算
  intervalHours: 24,
  tzOffset: DEFAULT_TZ_OFFSET,
});

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

function clampInt(value, min, max, fallback) {
  const n = parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

/** 规范化调度配置；非法值回退默认，不抛错（配置来自用户表单） */
export function normalizeSchedule(input = {}, fallbackTz = DEFAULT_TZ_OFFSET) {
  const src = input && typeof input === 'object' ? input : {};
  const frequency = ['daily', 'weekly', 'monthly', 'interval'].includes(src.frequency)
    ? src.frequency
    : DEFAULT_SCHEDULE.frequency;
  const time = /^([01]?\d|2[0-3]):[0-5]\d$/.test(String(src.time || ''))
    ? String(src.time).padStart(5, '0')
    : DEFAULT_SCHEDULE.time;
  const tz = Number(src.tzOffset);
  return {
    enabled: src.enabled === true || src.enabled === 'on' || src.enabled === '1' || src.enabled === 1,
    frequency,
    time,
    weekday: clampInt(src.weekday, 1, 7, DEFAULT_SCHEDULE.weekday),
    monthDay: clampInt(src.monthDay, 1, 28, DEFAULT_SCHEDULE.monthDay),
    intervalHours: clampInt(src.intervalHours, 1, 24 * 30, DEFAULT_SCHEDULE.intervalHours),
    tzOffset: Number.isFinite(tz) && tz >= -12 && tz <= 14 ? tz : clampInt(fallbackTz, -12, 14, DEFAULT_TZ_OFFSET),
  };
}

/** 把 epoch 毫秒平移到“本地墙上时间”，用 UTC getter 读取 */
function shifted(ms, tzOffset) {
  return new Date(ms + tzOffset * HOUR);
}

function parseTime(time) {
  const [h, m] = String(time).split(':').map((v) => parseInt(v, 10));
  return { h, m };
}

/** 当地“今天 HH:mm”对应的 epoch 毫秒 */
function todayAt(ms, schedule) {
  const d = shifted(ms, schedule.tzOffset);
  const { h, m } = parseTime(schedule.time);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), h, m) - schedule.tzOffset * HOUR;
}

/** 本周计划时间（weekday：1=周一…7=周日） */
function weekAt(ms, schedule) {
  const d = shifted(ms, schedule.tzOffset);
  const isoDow = ((d.getUTCDay() + 6) % 7) + 1;
  return todayAt(ms, schedule) - (isoDow - schedule.weekday) * DAY;
}

/** 本月计划时间（1–28 日） */
function monthAt(ms, schedule, monthShift = 0) {
  const d = shifted(ms, schedule.tzOffset);
  const { h, m } = parseTime(schedule.time);
  return (
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + monthShift, schedule.monthDay, h, m) -
    schedule.tzOffset * HOUR
  );
}

/**
 * 下一次计划执行时间（严格晚于 fromMs）。
 * interval 依赖 lastSuccessAt；从未成功过则视为立即到期。
 */
export function nextRunAt(schedule, fromMs, lastSuccessAt = 0) {
  const s = normalizeSchedule(schedule);
  switch (s.frequency) {
    case 'weekly': {
      const cur = weekAt(fromMs, s);
      return cur > fromMs ? cur : cur + 7 * DAY;
    }
    case 'monthly': {
      const cur = monthAt(fromMs, s);
      return cur > fromMs ? cur : monthAt(fromMs, s, 1);
    }
    case 'interval':
      return (lastSuccessAt || fromMs) + s.intervalHours * HOUR;
    case 'daily':
    default: {
      const cur = todayAt(fromMs, s);
      return cur > fromMs ? cur : cur + DAY;
    }
  }
}

function slotOf(schedule, scheduledAt) {
  const d = shifted(scheduledAt, schedule.tzOffset);
  const date = d.toISOString().slice(0, 10);
  if (schedule.frequency === 'interval') return `interval:${scheduledAt}`;
  return `${schedule.frequency}:${date}T${schedule.time}+${schedule.tzOffset}`;
}

/**
 * 判断本次唤醒是否应执行备份。
 *
 * @param {object} args
 * @param {object} args.schedule  已 normalize 的调度配置
 * @param {object} [args.state]   运行状态（lastStatus/lastSuccessAt/nextRetryAt…）
 * @param {number} [args.now]
 * @param {boolean} [args.force]  跳过周期与退避判断（不跳过锁，锁在 runner 中处理）
 * @returns {{due:boolean, reason?:string, scheduledAt?:number, slot?:string, nextRunAt:number}}
 */
export function evaluateSchedule({ schedule, state = {}, now = Date.now(), force = false }) {
  const s = normalizeSchedule(schedule);
  const st = state && typeof state === 'object' ? state : {};
  const lastSuccessAt = Number(st.lastSuccessAt) || 0;
  const upcoming = nextRunAt(s, now, lastSuccessAt);

  if (force) {
    return { due: true, scheduledAt: now, slot: `force:${now}`, nextRunAt: upcoming };
  }
  if (!s.enabled) return { due: false, reason: 'disabled', nextRunAt: upcoming };

  const retryAt = Number(st.nextRetryAt) || 0;
  if (st.lastStatus === 'error' && retryAt > now) {
    return { due: false, reason: 'retry_backoff', nextRunAt: retryAt };
  }

  if (s.frequency === 'interval') {
    if (!lastSuccessAt) {
      return { due: true, scheduledAt: now, slot: slotOf(s, now), nextRunAt: now + s.intervalHours * HOUR };
    }
    const target = lastSuccessAt + s.intervalHours * HOUR;
    if (now < target) return { due: false, reason: 'interval_wait', nextRunAt: target };
    return { due: true, scheduledAt: target, slot: slotOf(s, target), nextRunAt: target + s.intervalHours * HOUR };
  }

  const scheduledAt =
    s.frequency === 'weekly' ? weekAt(now, s) : s.frequency === 'monthly' ? monthAt(now, s) : todayAt(now, s);

  if (now < scheduledAt) {
    return { due: false, reason: 'before_time', nextRunAt: scheduledAt };
  }

  // 同一计划时间已成功过 → 不重复执行。
  // 用 lastSuccessAt >= scheduledAt 而不是仅比较日期：
  // 当天把时间改晚（scheduledAt 变大）会重新到期；改早则依旧跳过。
  if (st.lastStatus !== 'error' && lastSuccessAt && lastSuccessAt >= scheduledAt) {
    return { due: false, reason: 'already_run', nextRunAt: upcoming };
  }

  return { due: true, scheduledAt, slot: slotOf(s, scheduledAt), nextRunAt: upcoming };
}

/** 按固定时区偏移格式化 epoch 毫秒，用于后台状态展示 */
export function formatInTz(ms, tzOffset = DEFAULT_TZ_OFFSET) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return '';
  const d = shifted(n, tzOffset);
  const sign = tzOffset >= 0 ? '+' : '-';
  const abs = Math.abs(tzOffset);
  return `${d.toISOString().slice(0, 16).replace('T', ' ')} (UTC${sign}${abs})`;
}
