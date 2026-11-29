/**
 * 图形验证码：无状态 SVG 验证码的签发与校验（v1.7.52）
 * 运行：node --test tests/test-captcha.mjs
 */
import test from 'node:test';
import assert from 'node:assert';
import { createCaptcha, verifyCaptcha, CAPTCHA_AFTER_FAILURES } from '../src/auth/captcha.js';

function makeDb(store = new Map()) {
  return {
    store,
    async getOption(n) {
      const v = store.get(n);
      return v === undefined ? null : v;
    },
    async setOption(n, v) { store.set(n, v); },
  };
}

test('签发：返回 svg 与四段式 token，答案不落库', async () => {
  const db = makeDb();
  const c = await createCaptcha({}, db);
  assert.ok(c.answer && c.answer.length === 4, '答案应为 4 位');
  assert.equal(c.token.split('.').length, 4, 'token 应为 exp.nonce.enc.sig 四段');
  assert.ok(c.svg.startsWith('<svg'), '应返回 SVG');
  assert.ok(![...db.store.values()].includes(c.answer), '答案不应写入 KV');
});

test('校验：正确答案通过，错误答案拒绝', async () => {
  const db = makeDb();
  const c = await createCaptcha({}, db);
  assert.equal(await verifyCaptcha({}, db, c.token, c.answer), true);
  assert.equal(await verifyCaptcha({}, db, c.token, 'ZZZZ'), false);
  // 实现会 trim + toUpperCase 后比对，因此小写/带空格也应通过（对移动端输入更友好）
  assert.equal(await verifyCaptcha({}, db, c.token, c.answer.toLowerCase()), true, '小写输入应被归一化接受');
  assert.equal(await verifyCaptcha({}, db, c.token, ` ${c.answer} `), true, '首尾空格应被忽略');
});

test('校验：篡改 / 过期 / 结构非法一律拒绝', async () => {
  const db = makeDb();
  const c = await createCaptcha({}, db);
  const parts = c.token.split('.');
  const tampered = `${parts[0]}.${parts[1]}.${parts[2]}.AAAA`;
  assert.equal(await verifyCaptcha({}, db, tampered, c.answer), false, '签名篡改应拒绝');
  assert.equal(await verifyCaptcha({}, db, 'garbage', c.answer), false, '结构非法应拒绝');
  assert.equal(await verifyCaptcha({}, db, '1.2.3.4', c.answer), false, '非法字段应拒绝');

  const expired = await createCaptcha({}, db, { ttlMs: -1000 });
  assert.equal(await verifyCaptcha({}, db, expired.token, expired.answer), false, '过期应拒绝');
});

test('阈值常量：失败 3 次后要求验证码', () => {
  assert.equal(CAPTCHA_AFTER_FAILURES, 3);
});
