/**
 * 备份 gzip 工具 —— 使用 pako（纯 JS）。
 * EdgeOne 运行时不保证 CompressionStream/DecompressionStream，线上实测会回退明文；
 * pako 在 Node 与 Edge Runtime 都能工作。
 */
import { gzip, ungzip } from 'pako';

const GZIP_MAGIC_0 = 0x1f;
const GZIP_MAGIC_1 = 0x8b;

export function isGzip(bytes) {
  return Boolean(bytes && bytes.length >= 2 && bytes[0] === GZIP_MAGIC_0 && bytes[1] === GZIP_MAGIC_1);
}

export async function gzipBytes(bytes) {
  return gzip(bytes);
}

export async function gunzipBytes(bytes, { maxBytes = 40 * 1024 * 1024 } = {}) {
  const out = ungzip(bytes);
  if (out.byteLength > maxBytes) {
    throw new Error('解压后备份超过限制');
  }
  return out;
}