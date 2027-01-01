import { KodaError } from '@koda/contracts/errors';

export function encodeBase64(bytes: Uint8Array) {
  let binary = '';
  for (let pos = 0; pos < bytes.length; pos += 32_768)
    binary += String.fromCharCode(...bytes.subarray(pos, pos + 32_768));
  return btoa(binary);
}
export function decodeBase64(text: string) {
  try {
    const binary = atob(text);
    if (btoa(binary) === text) return Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
  } catch {
    // Report neither data nor a browser-specific exception.
  }
  throw new KodaError('rpc.invalid_input');
}
export async function sha256(bytes: Uint8Array) {
  if (!globalThis.crypto?.subtle) throw new KodaError('core.unavailable');
  const digest = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
