/**
 * 备份 gzip 工具 —— 基于 Web Streams，Edge Runtime 与 Node 22 通用。
 * 压缩后的备份可绕过 EdgeOne 1MB 请求体限制，导入时按 magic 自动识别。
 */
const GZIP_MAGIC_0 = 0x1f;
const GZIP_MAGIC_1 = 0x8b;

export function isGzip(bytes) {
  return Boolean(bytes && bytes.length >= 2 && bytes[0] === GZIP_MAGIC_0 && bytes[1] === GZIP_MAGIC_1);
}

export async function gzipBytes(bytes) {
  if (typeof CompressionStream !== 'function') {
    throw new Error('当前运行时不支持 gzip 压缩');
  }
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function gunzipBytes(bytes, { maxBytes = 40 * 1024 * 1024 } = {}) {
  if (typeof DecompressionStream !== 'function') {
    throw new Error('当前运行时不支持 gzip 解压');
  }
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  const out = new Uint8Array(await new Response(stream).arrayBuffer());
  if (out.byteLength > maxBytes) {
    throw new Error('解压后备份超过限制');
  }
  return out;
}