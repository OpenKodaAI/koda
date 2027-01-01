import { Buffer } from 'node:buffer';
import { createHmac, hkdfSync, KeyObject } from 'node:crypto';
import { expect, it } from 'vitest';
import { rowMacKey, signRow, verifyRow } from './mac';

it('L03 AC 30 preserves the original signed bytes for stored rows', () => {
  const synthetic = Buffer.alloc(32, 7);
  for (const [table, name, version, bytes] of [
    ['tool_definitions', 'read_file', 1, Buffer.from('[null,1]')],
    ['表', 'café\u0000𐐷', 0, Buffer.alloc(0)],
    ['a\ud800', '\udc00b', Number.MAX_SAFE_INTEGER, Buffer.from([0, 255, 128])],
  ] as const) {
    const separator = Buffer.from([0]);
    const previous = createHmac('sha256', synthetic)
      .update(Buffer.from(table, 'utf8'))
      .update(separator)
      .update(Buffer.from(name, 'utf8'))
      .update(separator)
      .update(Buffer.from(String(version), 'utf8'))
      .update(separator)
      .update(bytes)
      .digest('base64');
    const actual = signRow('vk_fixture', synthetic, table, name, version, bytes);
    expect(actual === `vk_fixture:${version}:${previous}`).toBe(true);
  }
});

it('L03 AC 30 prepares one MAC key per data buffer and checks the live key on every read', () => {
  const data = Buffer.alloc(32, 4);
  const prepared = rowMacKey(data);
  const fresh = Buffer.from(data);
  const bytes = Buffer.from('[null,1]');
  const previous = Buffer.from(hkdfSync('sha256', data, Buffer.alloc(0), 'koda-row-mac-v1', 32));
  const stored = signRow('vk_fixture', previous, 'tool_definitions', 'lookup', 9, bytes);
  const verify = (key?: Buffer) =>
    verifyRow(stored, () => key, 'tool_definitions', 'lookup', bytes);
  expect(signRow('vk_fixture', prepared, 'tool_definitions', 'lookup', 9, bytes) === stored).toBe(
    true,
  );
  expect(verify(data)).toBe(9);
  expect(verify()).toBeNull();
  expect(verify(Buffer.alloc(32, 9))).toBeNull();
  expect(verify(fresh)).toBe(9);
  expect(rowMacKey(data) === prepared).toBe(true);
  expect(rowMacKey(fresh) === prepared).toBe(false);
  expect(prepared instanceof KeyObject).toBe(true);
});
