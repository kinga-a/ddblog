/**
 * 备份凭据静态加密 —— WebDAV 密码 / 备份加密密码在 KV 中的保存形态。
 *
 * 根密钥来自环境变量 BACKUP_CREDENTIAL_SECRET（建议 openssl rand -hex 32）。
 * 通过 HKDF-SHA256 派生 AES-256-GCM 密钥，密文格式：
 *   enc:v1:<base64(iv(12B) + ciphertext + tag)>
 *
 * 兼容策略：
 * - 未配置根密钥时按原明文行为保存（后台会提示建议配置）；
 * - 读取时明文与 enc:v1 都接受；
 * - 根密钥变更导致解密失败时抛出可操作的中文错误，由调用方展示，
 *   不让备份页 500。
 *
 * 只用 WebCrypto，Node 与 Edge 运行时通用。
 */

const PREFIX = 'enc:v1:';
const IV_BYTES = 12;
const HKDF_INFO = new TextEncoder().encode('ddblog-backup-credentials-v1');

const keyCache = new Map();

function subtle() {
  const c = globalThis.crypto;
  if (!c || !c.subtle) throw new Error('当前运行时不支持 WebCrypto，无法加密凭据');
  return c.subtle;
}

export function credentialSecret(env) {
  return String(
    (env && env.BACKUP_CREDENTIAL_SECRET) ||
      globalThis.process?.env?.BACKUP_CREDENTIAL_SECRET ||
      ''
  ).trim();
}

export function isEncryptedSecret(value) {
  return typeof value === 'string' && value.startsWith(PREFIX);
}

function toBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

function fromBase64(text) {
  const binary = atob(String(text || ''));
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

async function deriveKey(secret) {
  const hit = keyCache.get(secret);
  if (hit) return hit;
  const base = await subtle().importKey('raw', new TextEncoder().encode(secret), 'HKDF', false, ['deriveKey']);
  const key = await subtle().deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: HKDF_INFO },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
  keyCache.set(secret, key);
  return key;
}

/** 加密凭据；secret 为空时原样返回明文（由调用方决定是否允许） */
export async function encryptSecret(plain, secret) {
  const text = String(plain || '');
  if (!text || !secret) return text;
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const key = await deriveKey(secret);
  const cipher = new Uint8Array(
    await subtle().encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(text))
  );
  const packed = new Uint8Array(iv.length + cipher.length);
  packed.set(iv, 0);
  packed.set(cipher, iv.length);
  return PREFIX + toBase64(packed);
}

/** 解密 enc:v1 凭据；失败抛出中文错误 */
export async function decryptSecret(value, secret) {
  if (!isEncryptedSecret(value)) return String(value || '');
  if (!secret) {
    throw new Error('已保存的密码是密文，但未配置 BACKUP_CREDENTIAL_SECRET，请在环境变量中恢复该密钥或重新填写密码');
  }
  let packed;
  try {
    packed = fromBase64(String(value).slice(PREFIX.length));
  } catch {
    throw new Error('已保存的密码密文格式损坏，请重新填写');
  }
  if (packed.length <= IV_BYTES) throw new Error('已保存的密码密文格式损坏，请重新填写');
  const iv = packed.subarray(0, IV_BYTES);
  const data = packed.subarray(IV_BYTES);
  try {
    const key = await deriveKey(secret);
    const plain = await subtle().decrypt({ name: 'AES-GCM', iv }, key, data);
    return new TextDecoder().decode(plain);
  } catch {
    throw new Error('已保存的 WebDAV 密码或备份密码无法解密，通常是 BACKUP_CREDENTIAL_SECRET 已变更，请重新填写');
  }
}

/** 读取存储值：明文原样返回，密文解密 */
export async function resolveSecret(stored, secret) {
  if (isEncryptedSecret(stored)) return decryptSecret(stored, secret);
  return String(stored || '');
}
