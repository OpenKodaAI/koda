import { execFileSync } from 'node:child_process';
import { dirname } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { guideAddon } from '../../src/main/permissions/addon';
import { program } from './program';

/** `koda-guide` on the Mac of the person who runs it (docs/spec/16-permissions.md §5). */
describe.skipIf(process.platform !== 'darwin')('koda-guide', () => {
  const addon = () => guideAddon([dirname(program('koda-guide.node'))], process.platform);
  const settings = (...args: string[]) => execFileSync('/usr/bin/open', args, { timeout: 20_000 });
  afterAll(() => {
    execFileSync('/usr/bin/pkill', ['-x', 'System Settings']);
  });

  it('[macos-ci]: loads, and says whether this process may see the screen', () => {
    expect(typeof addon()?.screen()).toBe('boolean');
  });

  it('[macos-ci]: finds the window of System Settings without a permission', async () => {
    settings('x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension');
    await vi.waitFor(
      () => {
        const seen = addon()?.settings();
        expect(seen?.open).toBe(true);
        expect(seen?.box?.width).toBeGreaterThan(200);
      },
      { timeout: 20_000, interval: 250 },
    );
  });
});
