/**
 * 备份 gzip 压缩：导出压缩、导入自动识别（v1.7.53）
 * 运行：node --test tests/test-backup-gzip.mjs
 */
import test from 'node:test';
import assert from 'node:assert';
import { isGzip, gzipBytes, gunzipBytes } from '../src/backup-gzip.js';

const sample = () => new TextEncoder().encode(JSON.stringify({
  posts: Array.from({ length: 200 }, (_, i) => ({ id: i, title: `文章 ${i}`, text: '正文内容'.repeat(50) })),
}));

test('gzip 往返：内容一致', async () => {
  const raw = sample();
  const gz = await gzipBytes(raw);
  const back = await gunzipBytes(gz);
  assert.deepEqual([...back], [...raw], '解压后应与原文完全一致');
});

test('gzip 体积显著缩小', async () => {
  const raw = sample();
  const gz = await gzipBytes(raw);
  assert.ok(gz.length < raw.length * 0.5, `压缩率不足：${raw.length} → ${gz.length}`);
});

test('isGzip 能识别压缩包与明文 JSON', async () => {
  const gz = await gzipBytes(sample());
  assert.equal(isGzip(gz), true, 'gzip 魔数应识别为压缩包');
  assert.equal(isGzip(sample()), false, '明文 JSON 不应误判');
});

test('解压上限：超过 maxBytes 时中止', async () => {
  const raw = sample();
  const gz = await gzipBytes(raw);
  await assert.rejects(() => gunzipBytes(gz, { maxBytes: 1024 }), '超过上限应报错');
});
