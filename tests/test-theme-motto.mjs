/**
 * 主题「座右铭」的取值、延后加载与回退行为测试。
 *
 * 5iblog.global.js 是整包上线的第三方脚本，直接跑会拉进来一大堆 DOM 依赖。
 * 这里只把座右铭那一段代码块原样抠出来，注入桩 $、Blog、setTimeout 后执行——
 * 验的是真实分支行为，不是源码里有没有某个字符串。
 *
 * v1.9.3 起：接口地址先立即显示默认文案，把诗词 XHR 延后 1.2 秒（超时 1.5 秒），
 * 因此断言需配合“手动触发定时器”来验最终状态。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const SRC = fs.readFileSync(
  new URL('../usr/themes/5iblog/assets/js/5iblog.global.js', import.meta.url), 'utf8');

const DEFAULT_MOTTO = '有钱终成眷属，没钱亲眼目睹';

/** 抠出「座右铭」那个代码块（按花括号配平） */
function mottoBlock() {
  const start = SRC.indexOf('/* 座右铭 */');
  assert.ok(start > 0, '5iblog.global.js 里应仍存在座右铭代码块');
  const open = SRC.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < SRC.length; i++) {
    if (SRC[i] === '{') depth++;
    else if (SRC[i] === '}') {
      depth--;
      if (depth === 0) return SRC.slice(start, i + 1);
    }
  }
  throw new Error('座右铭代码块的花括号没配平');
}

/**
 * 跑一次座右铭逻辑，返回 {painted, timers}。
 * timers 里是延迟任务，调用 flush() 会按注册顺序立即执行，模拟“首屏 1.2 秒后”。
 */
function run(motto, ajax) {
  const painted = [];
  const timers = [];
  const $ = () => ({ html: (t) => painted.push(t) });
  $.ajax = ajax;
  const setTimeoutStub = (fn, ms) => { timers.push({ fn, ms }); return timers.length; };
  new Function('$', 'Blog', 'setTimeout', mottoBlock())($, { MOTTO: motto }, setTimeoutStub);
  const flush = () => { timers.forEach((t) => t.fn()); };
  return { painted, timers, flush };
}

const okAjax = (res) => (_opts) => _opts.success(res);

test('纯文字格言直接显示，不发请求', () => {
  let called = false;
  const { painted, timers } = run('随便一句', () => { called = true; });
  assert.deepEqual(painted, ['随便一句']);
  assert.equal(called, false, '不含 http 的格言不该走 ajax');
  assert.equal(timers.length, 0, '纯文字不应注册延迟任务');
});

test('未设置格言时用默认文案', () => {
  assert.deepEqual(run('', () => { throw new Error('不该发请求'); }).painted, [DEFAULT_MOTTO]);
  assert.deepEqual(run(undefined, () => { throw new Error('不该发请求'); }).painted, [DEFAULT_MOTTO]);
});

test('接口格言先显示默认文案，并把请求延后 1.2 秒', () => {
  const { painted, timers } = run('https://v1.jinrishici.com/rensheng.txt', () => {});
  assert.deepEqual(painted, [DEFAULT_MOTTO], '首屏应先用默认文案，不等外部 XHR');
  assert.equal(timers.length, 1, '应注册一个延迟任务');
  assert.equal(timers[0].ms, 1200, '延后时长应为 1200ms');
});

test('接口正常返回时覆盖为接口内容', () => {
  const { painted, flush } = run('https://v1.jinrishici.com/rensheng.txt', okAjax('统豺虎，御边幅。'));
  flush();
  assert.deepEqual(painted, [DEFAULT_MOTTO, '统豺虎，御边幅。']);
});

test('接口失败时退回默认文案，而不是留空', () => {
  let opts = null;
  const { painted, flush } = run('https://v1.jinrishici.com/rensheng.txt', (o) => { opts = o; o.error(); });
  flush();
  assert.ok(opts && opts.error, '必须注册 error 回调，否则失败时无从兜底');
  assert.deepEqual(painted, [DEFAULT_MOTTO, DEFAULT_MOTTO], '接口失败应退回默认文案');
});

test('接口返回空内容时也退回默认文案', () => {
  for (const res of ['', '   ', null, undefined]) {
    const { painted, flush } = run('https://v1.jinrishici.com/rensheng.txt', okAjax(res));
    flush();
    assert.deepEqual(
      painted,
      [DEFAULT_MOTTO, DEFAULT_MOTTO],
      `返回 ${JSON.stringify(res)} 时应退回默认文案`
    );
  }
});

test('ajax 请求带 dataType:text 与 1.5 秒超时——接口返回 JSON 会把原始 JSON 糊到页面上', () => {
  let opts = null;
  const { flush } = run('https://example.com/motto', (o) => { opts = o; });
  flush();
  assert.ok(opts, '应发出 ajax 请求');
  assert.equal(opts.dataType, 'text');
  assert.equal(opts.url, 'https://example.com/motto');
  assert.equal(opts.timeout, 1500, '超时应为 1500ms');
});
