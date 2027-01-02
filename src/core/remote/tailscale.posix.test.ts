import { afterEach, describe, expect, it } from 'vitest';
import { createProbeRunner, type ProbeRunner } from '../processes';
import { createTailnet } from './tailscale';
import { TAILSCALE_ENVIRONMENT } from './tailscale-cli';
import { fakeTailscale, memoryOf, reasonOf } from '../../../test/fixtures/tailscale';

/** The driver with a program that the system starts (L24 §5.1). */

const ORIGIN = 'https://desk.tail1234.ts.net';
const made: { remove(): void }[] = [];
afterEach(() => made.splice(0).forEach((one) => one.remove()));

/** `limitMs`: a shorter one than the real ones, for a program that uses all of it. */
function rig(
  change: Parameters<typeof fakeTailscale>[0] = {},
  { environment = TAILSCALE_ENVIRONMENT, limitMs = Infinity } = {},
) {
  const fake = fakeTailscale(change);
  made.push(fake);
  const source = { PATH: fake.path, HOME: fake.path, KODA_SECRET: 'x' };
  const real = createProbeRunner(source, environment);
  const runner: ProbeRunner = {
    run: (command, args, ms, maxBytes, enough) =>
      real.run(command, args, Math.min(ms, limitMs), maxBytes, enough),
  };
  const tailnet = createTailnet({
    runner,
    platform: 'linux',
    memory: memoryOf(),
    logger: { warn: () => undefined },
  });
  return { ...fake, tailnet };
}

// The program of the fixture is a script, and Windows starts none. `tailscale-cli.test.ts` has its
// place there.
describe.skipIf(process.platform === 'win32')('a program that the system starts', () => {
  it('R5900: asks the program of the Mac app as a command line, and not as the window', async () => {
    const app = rig({ kind: 'app' });
    expect(await app.tailnet.up(7319)).toBe(ORIGIN);
    for (const { env } of app.asked()) {
      expect(env).toEqual(expect.arrayContaining(['HOME', 'TAILSCALE_BE_CLI', 'TERM']));
      expect(env).not.toContain('KODA_SECRET');
    }
    // What every other short command of Koda gets is not enough for it.
    const bare = rig({ kind: 'app' }, { environment: {} });
    expect(await reasonOf(bare.tailnet.up(7319))).toBe('not_running');
  });

  it('R5900: ends a program that never answers, also one that does not listen to SIGTERM', async () => {
    const { tailnet } = rig({ kind: 'blocks' }, { limitMs: 500 });
    expect(await reasonOf(tailnet.up(7319))).toBe('no_answer');
    expect(await tailnet.obstacle()).toMatchObject({
      messageRef: { params: { reason: 'no_answer' } },
    });
  });

  it('tells what is wrong from what the program says', async () => {
    const cases = [
      [{ kind: 'no-daemon' }, 'not_running'],
      [{ kind: 'not-admin' }, 'not_allowed'],
      [{ kind: 'read-only' }, 'not_allowed'],
      [{ backend: 'Stopped' }, 'stopped'],
      [{ backend: 'NeedsLogin' }, 'signed_out'],
      [{ backend: 'NeedsMachineAuth' }, 'needs_approval'],
      [{ backend: 'Starting' }, 'starting'],
      [{ version: '1.50.1-t1234' }, 'outdated'],
    ] as const;
    for (const [change, reason] of cases)
      expect(await reasonOf(rig(change).tailnet.up(7319)), reason).toBe(reason);
  });

  // The waiting program would use its ten seconds, and the test has five.
  it.each([true, false])(
    'R5901: gives the page that turns certificates on, whether the program waits (%s) or ends well',
    async (wait) => {
      const url = 'https://login.tailscale.com/f/serve?node=nTEST1CNTRL';
      const t = rig({ https: false, feature: { url, wait } });
      await expect(t.tailnet.up(7319)).rejects.toMatchObject({
        messageRef: { params: { reason: 'https_disabled', url } },
      });
      expect(t.read().serve).toEqual({});
      // A later look says the same and asks the coordination server nothing.
      const before = t.asked().length;
      expect(await t.tailnet.obstacle()).toMatchObject({ messageRef: { params: { url } } });
      expect(
        t
          .asked()
          .slice(before)
          .map(({ line }) => line),
      ).toEqual(['status --json --peers=false']);
      t.set({ https: true });
      expect(await t.tailnet.obstacle()).toBeUndefined();
      expect(await t.tailnet.up(7319)).toBe(ORIGIN);
    },
  );

  it('gives no link of another coordination server to a button of Koda', async () => {
    const t = rig({ https: false, feature: { url: 'https://evil.example/f/serve', wait: false } });
    const error: unknown = await t.tailnet.up(7319).catch((thrown: unknown) => thrown);
    expect(error).toMatchObject({ messageRef: { params: { reason: 'https_disabled' } } });
    expect(JSON.stringify(error)).not.toContain('evil.example');
  });

  it.each(['null', '{}'] as const)('takes %s for nothing that is served', async (nothing) => {
    const t = rig({ nothing });
    expect(await t.tailnet.up(7319)).toBe(ORIGIN);
    await t.tailnet.down();
    expect(t.read().serve).toEqual({});
  });

  it('R5905: has the certificate made before the first visit, and never sees its key', async () => {
    const t = rig();
    await t.tailnet.up(7319);
    await expect
      .poll(() => t.asked().at(-1)?.line, { timeout: 5_000 })
      .toBe('cert --cert-file=- desk.tail1234.ts.net');
  });
});
