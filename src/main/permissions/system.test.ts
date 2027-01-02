import { chmodSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { lookInto, neighbours, touchNetwork } from './system';

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'koda-folders-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it('opens the folders that are there', async () => {
  mkdirSync(join(root, 'Desktop'));
  await expect(lookInto([join(root, 'Desktop'), join(root, 'none')])).resolves.toBe('granted');
  await expect(lookInto([join(root, 'none')])).resolves.toBe('unknown');
});

// Root and Windows read a folder without its bits.
it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('hears a refusal', async () => {
  const closed = join(root, 'Documents');
  mkdirSync(closed);
  chmodSync(closed, 0);
  await expect(lookInto([root, closed])).resolves.toBe('denied');
  chmodSync(closed, 0o700);
});

it('has one address for each network with a link-local address', () => {
  const entry = { netmask: '', mac: '', cidr: null };
  const found = neighbours({
    lo0: [{ ...entry, address: 'fe80::1', family: 'IPv6', internal: true, scopeid: 1 }],
    en0: [
      { ...entry, address: '192.168.0.4', family: 'IPv4', internal: false },
      { ...entry, address: 'fe80::1c2', family: 'IPv6', internal: false, scopeid: 4 },
    ],
    en1: [{ ...entry, address: '10.0.0.4', family: 'IPv4', internal: false }],
  });
  expect(found).toHaveLength(1);
  expect(found[0]).toMatch(/^fe80::[0-9a-f]+:[0-9a-f]+:[0-9a-f]+:[0-9a-f]+%en0$/);
});

it('ends when a network refuses, and when there is none', async () => {
  await expect(touchNetwork([])).resolves.toBeUndefined();
  await expect(touchNetwork(['fe80::1:2:3:4%koda-none'])).resolves.toBeUndefined();
});
