import { Buffer } from 'node:buffer';
import {
  createHash,
  createHmac,
  createSecretKey,
  hkdfSync,
  timingSafeEqual,
  type KeyObject,
} from 'node:crypto';

/**
 * The row MAC format (L03 §5.14 "MAC"): `mac = <vk_id>:<ver>:base64(HMAC-SHA256(rowMacKey, table ‖
 * 0x00 ‖ key bytes ‖ 0x00 ‖ ver ‖ 0x00 ‖ canonical row bytes))`. `rowMacKey` is derived from the
 * vault data key with HKDF, so the data key itself never signs anything. `unsigned` marks a row
 * written while Koda could not sign.
 */

export const UNSIGNED = 'unsigned';
const INFO = 'koda-row-mac-v1';

const derived = new WeakMap<Buffer, KeyObject>();

/**
 * The row-MAC key of one data key (never stored, never leaves the Core). Memoised per key buffer:
 * every decision verifies the rows it reads (adv-m3 tools #2), so HKDF must not run per read.
 */
export function rowMacKey(dataKey: Buffer): KeyObject {
  const known = derived.get(dataKey);
  if (known) return known;
  const bytes = Buffer.from(hkdfSync('sha256', dataKey, Buffer.alloc(0), INFO, 32));
  try {
    // Reimporting the same bytes for every HMAC dominates a signed inventory read.
    const key = createSecretKey(bytes);
    derived.set(dataKey, key);
    return key;
  } finally {
    bytes.fill(0);
  }
}

function digest(
  key: Buffer | KeyObject,
  table: string,
  rowKey: string,
  ver: number,
  canonical: Buffer,
) {
  return createHmac('sha256', key)
    .update(`${table}\0${rowKey}\0${ver}\0`, 'utf8')
    .update(canonical)
    .digest();
}

export function signRow(
  keyId: string,
  key: Buffer | KeyObject,
  table: string,
  rowKey: string,
  ver: number,
  canonical: Buffer,
): string {
  return `${keyId}:${ver}:${digest(key, table, rowKey, ver, canonical).toString('base64')}`;
}

export interface ParsedMac {
  keyId: string;
  ver: number;
  digest: Buffer;
}

/** Parses a stored MAC; `null` for `unsigned` or anything malformed. */
export function parseMac(mac: string): ParsedMac | null {
  const parts = mac.split(':');
  if (parts.length !== 3) return null;
  const [keyId, verText, b64] = parts as [string, string, string];
  if (!/^vk_[0-9A-Za-z]{1,64}$/.test(keyId) || !/^(0|[1-9][0-9]{0,15})$/.test(verText)) return null;
  const raw = Buffer.from(b64, 'base64');
  if (raw.length !== 32 || raw.toString('base64') !== b64) return null;
  return { keyId, ver: Number(verText), digest: raw };
}

/**
 * Checks `mac` for the row; the key comes from `keyFor` (a retired key this process still holds
 * verifies until the re-key is done). Returns the signed version, or `null` when it fails.
 */
export function verifyRow(
  mac: string,
  keyFor: (keyId: string) => Buffer | undefined,
  table: string,
  rowKey: string,
  canonical: Buffer,
): number | null {
  const parsed = parseMac(mac);
  if (!parsed) return null;
  const dataKey = keyFor(parsed.keyId);
  if (!dataKey) return null;
  const expected = digest(rowMacKey(dataKey), table, rowKey, parsed.ver, canonical);
  return timingSafeEqual(expected, parsed.digest) ? parsed.ver : null;
}

export function sha256Hex(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}
