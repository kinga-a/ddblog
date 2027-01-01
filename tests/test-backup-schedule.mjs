/**
 * 自动备份调度纯函数测试
 *
 *   node --test tests/test-backup-schedule.mjs
 *
 * 覆盖：默认值/规范化、disabled、before_time/due/already_run、
 * 当天改晚补跑与改早不重复、weekly/monthly/interval、失败退避、force、时区换算。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_SCHEDULE,
  RETRY_BACKOFF_MS,
  normalizeSchedule,
  nextRunAt,
  evaluateSchedule,
  formatInTz,
} from '../src/backup-schedule.js';

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

/** 北京时间墙上时间 → epoch 毫秒 */
function bj(y, mo, d, h = 0, mi = 0) {
  return Date.UTC(y, mo - 1, d, h, mi) - 8 * HOUR;
}

const daily = (extra = {}) => normalizeSchedule({ enabled: true, frequency: 'daily', time: '03:30', ...extra });

test('normalizeSchedule：默认值与非法值回退', () => {
  const s = normalizeSchedule({});
  assert.equal(s.enabled, false);
  assert.equal(s.frequency, 'daily');
  assert.equal(s.time, '03:30');
  assert.equal(s.tzOffset, 8);

  const t = normalizeSchedule({
    enabled: 'on',
    frequency: 'bogus',
    time: '3:30',
    weekday: 0,
    monthDay: 31,
    intervalHours: 'abc',
    tzOffset: 99,
  });
  assert.equal(t.enabled, true);
  assert.equal(t.frequency, 'daily');
  assert.equal(t.time, '03:30');
  assert.equal(t.weekday, 1);
  assert.equal(t.monthDay, 28);
  assert.equal(t.intervalHours, DEFAULT_SCHEDULE.intervalHours);
  assert.equal(t.tzOffset, 8);

  assert.equal(normalizeSchedule({ time: '25:00' }).time, '03:30');
  assert.equal(normalizeSchedule({ intervalHours: 0 }).intervalHours, 1, '数值越界收敛到边界');
  assert.equal(normalizeSchedule({ tzOffset: -5 }).tzOffset, -5);
});

test('disabled：不执行', () => {
  const r = evaluateSchedule({ schedule: normalizeSchedule({}), now: bj(2027, 1, 1, 12) });
  assert.equal(r.due, false);
  assert.equal(r.reason, 'disabled');
});

test('daily：到点前 before_time，到点后 due', () => {
  const s = daily();
  const before = evaluateSchedule({ schedule: s, now: bj(2027, 1, 1, 3, 29) });
  assert.equal(before.due, false);
  assert.equal(before.reason, 'before_time');
  assert.equal(before.nextRunAt, bj(2027, 1, 1, 3, 30));

  const due = evaluateSchedule({ schedule: s, now: bj(2027, 1, 1, 3, 31) });
  assert.equal(due.due, true);
  assert.equal(due.scheduledAt, bj(2027, 1, 1, 3, 30));
  assert.equal(due.slot, 'daily:2027-01-01T03:30+8');
  assert.equal(due.nextRunAt, bj(2027, 1, 2, 3, 30));
});

test('daily：同一计划成功后 already_run，跨日再次 due', () => {
  const s = daily();
  const okAt = bj(2027, 1, 1, 3, 31);
  const again = evaluateSchedule({
    schedule: s,
    state: { lastStatus: 'ok', lastSuccessAt: okAt },
    now: bj(2027, 1, 1, 12),
  });
  assert.equal(again.due, false);
  assert.equal(again.reason, 'already_run');

  const nextDay = evaluateSchedule({
    schedule: s,
    state: { lastStatus: 'ok', lastSuccessAt: okAt },
    now: bj(2027, 1, 2, 3, 31),
  });
  assert.equal(nextDay.due, true);
});

test('daily：当天把时间改晚可补跑，改早不重复', () => {
  const okAt = bj(2027, 1, 1, 3, 31); // 03:30 那班已成功
  const later = daily({ time: '23:00' });
  const noon = evaluateSchedule({ schedule: later, state: { lastStatus: 'ok', lastSuccessAt: okAt }, now: bj(2027, 1, 1, 12) });
  assert.equal(noon.reason, 'before_time');
  const night = evaluateSchedule({ schedule: later, state: { lastStatus: 'ok', lastSuccessAt: okAt }, now: bj(2027, 1, 1, 23, 1) });
  assert.equal(night.due, true, '改晚后应按新时间补跑');

  const earlier = daily({ time: '01:00' });
  const okLate = bj(2027, 1, 1, 23, 1);
  const r = evaluateSchedule({ schedule: earlier, state: { lastStatus: 'ok', lastSuccessAt: okLate }, now: bj(2027, 1, 1, 23, 30) });
  assert.equal(r.reason, 'already_run', '改早后不应重复执行');
});

test('weekly：ISO 周一对齐与跨周', () => {
  const s = daily({ frequency: 'weekly', weekday: 1 });
  // 2027-01-01 是周五；本周一为 2026-12-28
  const due = evaluateSchedule({ schedule: s, now: bj(2027, 1, 1, 12) });
  assert.equal(due.due, true);
  assert.equal(due.scheduledAt, bj(2026, 12, 28, 3, 30));

  const done = evaluateSchedule({
    schedule: s,
    state: { lastStatus: 'ok', lastSuccessAt: bj(2026, 12, 28, 3, 31) },
    now: bj(2027, 1, 1, 12),
  });
  assert.equal(done.reason, 'already_run');
  assert.equal(done.nextRunAt, bj(2027, 1, 4, 3, 30));

  // 计划在本周稍后：周四唤醒、weekday=7（周日）→ before_time
  const sun = daily({ frequency: 'weekly', weekday: 7 });
  const r = evaluateSchedule({ schedule: sun, now: bj(2026, 12, 31, 12) });
  assert.equal(r.reason, 'before_time');
  assert.equal(r.nextRunAt, bj(2027, 1, 3, 3, 30));
});

test('monthly：本月未跑 due、未到日 before_time、跨月再次 due', () => {
  const s = daily({ frequency: 'monthly', monthDay: 1 });
  const jan = evaluateSchedule({ schedule: s, now: bj(2027, 1, 20, 12) });
  assert.equal(jan.due, true);
  assert.equal(jan.scheduledAt, bj(2027, 1, 1, 3, 30));

  const feb = evaluateSchedule({
    schedule: s,
    state: { lastStatus: 'ok', lastSuccessAt: bj(2027, 1, 1, 3, 31) },
    now: bj(2027, 2, 1, 3, 31),
  });
  assert.equal(feb.due, true);

  const mid = daily({ frequency: 'monthly', monthDay: 15 });
  const r = evaluateSchedule({ schedule: mid, now: bj(2027, 1, 2, 12) });
  assert.equal(r.reason, 'before_time');
  assert.equal(r.nextRunAt, bj(2027, 1, 15, 3, 30));
});

test('interval：首次立即、未到期等待、到期执行', () => {
  const s = daily({ frequency: 'interval', intervalHours: 24 });
  const now = bj(2027, 1, 1, 12);
  const first = evaluateSchedule({ schedule: s, now });
  assert.equal(first.due, true);

  const wait = evaluateSchedule({ schedule: s, state: { lastStatus: 'ok', lastSuccessAt: now - 23 * HOUR }, now });
  assert.equal(wait.reason, 'interval_wait');
  assert.equal(wait.nextRunAt, now + HOUR);

  const due = evaluateSchedule({ schedule: s, state: { lastStatus: 'ok', lastSuccessAt: now - 25 * HOUR }, now });
  assert.equal(due.due, true);
});

test('失败退避：15 分钟内不重试，过后恢复', () => {
  const s = daily();
  const now = bj(2027, 1, 1, 12);
  const backoff = evaluateSchedule({
    schedule: s,
    state: { lastStatus: 'error', nextRetryAt: now + 10 * 60 * 1000 },
    now,
  });
  assert.equal(backoff.reason, 'retry_backoff');
  assert.equal(backoff.nextRunAt, now + 10 * 60 * 1000);

  const retry = evaluateSchedule({
    schedule: s,
    state: { lastStatus: 'error', nextRetryAt: now - 1 },
    now,
  });
  assert.equal(retry.due, true, '上次失败且退避已过应重试');
  assert.equal(RETRY_BACKOFF_MS, 15 * 60 * 1000);
});

test('force：无视 disabled 与退避', () => {
  const r = evaluateSchedule({
    schedule: normalizeSchedule({}),
    state: { lastStatus: 'error', nextRetryAt: Date.now() + HOUR },
    now: bj(2027, 1, 1, 12),
    force: true,
  });
  assert.equal(r.due, true);
});

test('时区换算与展示', () => {
  // 北京时间 2027-01-01 03:30 = UTC 2026-12-31 19:30
  assert.equal(formatInTz(Date.UTC(2026, 11, 31, 19, 30), 8), '2027-01-01 03:30 (UTC+8)');
  assert.equal(formatInTz(0, 8), '');

  const s = daily();
  assert.equal(nextRunAt(s, bj(2027, 1, 1, 3, 30)), bj(2027, 1, 2, 3, 30), 'nextRunAt 必须严格晚于当前时间');
  assert.equal(nextRunAt(s, bj(2027, 1, 1, 3, 29)), bj(2027, 1, 1, 3, 30));

  const neg = normalizeSchedule({ enabled: true, time: '03:30', tzOffset: -5 });
  const r = evaluateSchedule({ schedule: neg, now: Date.UTC(2027, 0, 1, 8, 31) }); // 当地 03:31
  assert.equal(r.due, true);
  assert.equal(r.scheduledAt, Date.UTC(2027, 0, 1, 8, 30));
});
