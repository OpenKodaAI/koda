import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { BridgeParams } from '@koda/contracts/host-bridge';
import { createBackground, TOLD_FILE } from './background';
import { noticeText } from './notify/texts';
import { mainStrings } from './strings';

let dataDir: string;
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'koda-background-'));
});
afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

type Notice = BridgeParams<'notify.show'>;

it('says once for this computer that Koda goes on without a window (L01 §5.5)', async () => {
  const show = vi.fn((_notice: Notice) => Promise.resolve());
  const first = createBackground({ dataDir, show, log: () => undefined });
  expect(first.active).toBe(false);
  await Promise.all([first.stayed(), first.stayed()]);
  expect(first.active).toBe(true);
  expect(show).toHaveBeenCalledOnce();
  const { titleKey, bodyKey = '' } = show.mock.calls[0]![0];
  for (const locale of ['en', 'pt-BR'])
    for (const key of [titleKey, bodyKey])
      expect(noticeText(mainStrings(locale), key)).toMatch(/Koda/);
  // The next start of the app, and not again.
  await createBackground({ dataDir, show, log: () => undefined }).stayed();
  expect(show).toHaveBeenCalledOnce();
});

it('tries again when the system showed nothing', async () => {
  const show = vi.fn((_notice: Notice) => Promise.resolve());
  show.mockRejectedValueOnce(new Error('os-denied'));
  const log = vi.fn();
  const background = createBackground({ dataDir, show, log });
  await background.stayed();
  expect(log).toHaveBeenCalledOnce();
  expect(existsSync(join(dataDir, TOLD_FILE))).toBe(false);
  await background.stayed();
  expect(show).toHaveBeenCalledTimes(2);
  expect(existsSync(join(dataDir, TOLD_FILE))).toBe(true);
});

it('says nothing to a person who asked for it, and ends with the next window', async () => {
  const show = vi.fn((_notice: Notice) => Promise.resolve());
  const background = createBackground({ dataDir, show, log: () => undefined });
  background.chosen();
  expect(background.active).toBe(true);
  expect(show).not.toHaveBeenCalled();
  background.left();
  expect(background.active).toBe(false);
});
