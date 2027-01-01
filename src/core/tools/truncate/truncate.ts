/**
 * Result truncation (L08 §5.4): the model gets at most `max_result_tokens` (head 70 %, tail 30 %,
 * joined by a pointer to the blob that holds the whole result); stored results are capped at
 * 64 MB with the tail dropped and `lost_bytes` recorded; the UI preview is the first 2,000
 * characters without ANSI escapes.
 */

export const PREVIEW_CHARS = 2_000;
export const MAX_STORED_BYTES = 64 * 1024 * 1024;
const CHARS_PER_TOKEN = 3.5;

// ECMA-48 CSI and OSC sequences plus single-character escapes.
// eslint-disable-next-line no-control-regex -- matching terminal escape bytes is the point
const ANSI = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-_]/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI, '');
}

export function previewOf(text: string): string {
  return stripAnsi(text).slice(0, PREVIEW_CHARS);
}

export function tokensOf(text: string): number {
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

const utf8 = new TextEncoder();
const byteLength = (text: string) => utf8.encode(text).length;

export function omissionMarker(omittedBytes: number, blobId: string): string {
  return `\n[… ${omittedBytes} bytes omitted. Full output: ${blobId}. Use read_tool_output to page through it. …]\n`;
}

/** True when `text` is over the model budget of `maxTokens`. */
export function overBudget(text: string, maxTokens: number): boolean {
  return tokensOf(text) > maxTokens;
}

/** Head 70 % and tail 30 % of the budget around the marker. When reading only the two
 * ends of a stored result, count the full blob for the omission marker. */
export function headTail(
  text: string,
  maxTokens: number,
  blobId: string,
  totalBytes = byteLength(text),
): string {
  const budget = Math.floor(maxTokens * CHARS_PER_TOKEN);
  const probe = omissionMarker(totalBytes, blobId);
  const room = Math.max(0, budget - probe.length - 8);
  const head = text.slice(0, Math.floor(room * 0.7));
  const tail = text.slice(text.length - Math.floor(room * 0.3));
  const omitted = totalBytes - byteLength(head) - byteLength(tail);
  return `${head}${omissionMarker(omitted, blobId)}${tail}`;
}

/** Caps what is stored at 64 MB; the dropped tail is reported as `lost`. */
export function capStored(
  bytes: Uint8Array,
  max = MAX_STORED_BYTES,
): { bytes: Uint8Array; lost: number } {
  if (bytes.length <= max) return { bytes, lost: 0 };
  return { bytes: bytes.subarray(0, max), lost: bytes.length - max };
}

/** The largest prefix length of `bytes` up to `end` that does not split a UTF-8 sequence. */
export function utf8Boundary(bytes: Uint8Array, end: number): number {
  let cut = Math.min(end, bytes.length);
  if (cut === bytes.length) return cut;
  let back = 0;
  while (cut > 0 && back < 4 && ((bytes[cut] ?? 0) & 0xc0) === 0x80) {
    cut -= 1;
    back += 1;
  }
  return cut;
}
