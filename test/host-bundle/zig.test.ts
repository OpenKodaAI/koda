import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { fetchPinned } from '../../scripts/zig.mjs';

const data = Buffer.from('a compiler');
const pin = {
  url: 'https://example.com/zig.tar.xz',
  size: data.length,
  sha256: createHash('sha256').update(data).digest('hex'),
};
const answers =
  (body: Buffer, status = 200) =>
  () =>
    Promise.resolve(new Response(new Uint8Array(body), { status }));

it('R5280: takes only the bytes of the pin', async () => {
  expect((await fetchPinned(pin, answers(data))).equals(data)).toBe(true);
  await expect(fetchPinned(pin, answers(Buffer.from('a compilex')))).rejects.toThrow(
    'zig.tar.xz is not the pinned file',
  );
  await expect(fetchPinned({ ...pin, size: 1 }, answers(data))).rejects.toThrow('not the pinned');
  await expect(fetchPinned(pin, answers(data, 404))).rejects.toThrow('answered 404');
});

it('R5280: the pins name one version over HTTPS', () => {
  const { version, ...pins } = JSON.parse(
    readFileSync(join(import.meta.dirname, '../../scripts/zig.json'), 'utf8'),
  ) as { version: string } & Record<string, typeof pin>;
  for (const { url, size, sha256 } of Object.values(pins as Record<string, typeof pin>)) {
    expect(url).toMatch(new RegExp(`^https://ziglang\\.org/download/${version}/.*-${version}`));
    expect(size).toBeGreaterThan(0);
    expect(sha256).toMatch(/^[0-9a-f]{64}$/);
  }
});
