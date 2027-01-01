import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLogger, FakeClock, KodaError, memorySink } from '../../kernel';
import type { CoreLinkDeps } from './core-link';
import { desktopEnd, fakeCore, HOST, META, type DesktopEnd } from './testing';

const clock = () => new FakeClock(1_000);
const ends: { close(): void }[] = [];
let desk: FakeClock;
let far: FakeClock;
beforeEach(() => {
  [desk, far] = [clock(), clock()];
});
afterEach(() => {
  for (const end of ends.splice(0)) end.close();
});
const logger = () => createLogger({ clock: desk, sinks: [memorySink()], level: 'debug' });
async function core(given: Parameters<typeof fakeCore>[2] = {}) {
  const made = await fakeCore(far, logger(), given);
  ends.push(made);
  return made;
}
function desktop(where: { port: number | undefined }, patch: Partial<CoreLinkDeps> = {}) {
  const end = desktopEnd(desk, logger(), where, patch);
  ends.push({
    close() {
      end.service.stop();
      end.ssh.offline();
    },
  });
  return end;
}
const is = (end: DesktopEnd, state: string) => vi.waitFor(() => expect(end.state()).toBe(state));

describe('the link with the Core of a host', () => {
  it('L24b §5.14: checks the version, says hello and runs the steps in their order', async () => {
    const host = await core();
    const end = desktop(host);
    const ran: string[] = [];
    for (const number of [11, 2, 7, 4] as const)
      end.service.step({
        number,
        name: `step ${number}`,
        run: async ({ call }) => {
          if (number === 2) await call.hostlink.killSwitch({ engaged: false });
          ran.push(`${number}`);
        },
      });
    end.ssh.online();
    await is(end, 'linked');
    await end.service.current(HOST)?.ready;
    expect(host.said).toEqual(['version', 'hello', 'killSwitch false']);
    expect(ran).toEqual(['2', '4', '7', '11']);
    expect(end.seen).toEqual(['probing', 'handshaking', 'linked']);
  });

  it('L24b AC 94: a Core that was killed is started by the back-off timer', async () => {
    const host = await core();
    const where = { port: host.port as number | undefined };
    let next: Awaited<ReturnType<typeof core>> | undefined;
    const start = vi.fn(async () => {
      next = await core();
      where.port = next.port;
    });
    const end = desktop(where, { start });
    end.ssh.online();
    await is(end, 'linked');
    end.seen.length = 0;

    where.port = undefined;
    host.cut();
    await is(end, 'absent');
    expect(start).not.toHaveBeenCalled();
    desk.advance(1_000);
    await is(end, 'linked');
    expect(end.seen).toEqual(['absent', 'probing', 'starting', 'probing', 'handshaking', 'linked']);
    expect(start).toHaveBeenCalledOnce();
  });

  it('L24b AC 37: busy is said, and clears itself when the other desktop is gone', async () => {
    const host = await core({ closeWith: 4409 });
    const end = desktop(host);
    end.ssh.online();
    await is(end, 'busy');
    expect(end.service.status(HOST).error).toBe('host.link_busy');
    delete host.given.closeWith;
    desk.advance(1_000);
    await is(end, 'linked');
  });

  it('L24b AC 78: a listener with another key is refused and hears no call', async () => {
    const host = await core({ key: Buffer.alloc(32, 9) });
    const end = desktop(host);
    end.ssh.online();
    await vi.waitFor(() => expect(end.seen).toContain('refused'));
    expect(end.service.status(HOST)).toEqual({ state: 'absent', error: 'host.link_auth_failed' });
    expect(host.said.filter((what) => what === 'version' || what === 'hello')).toEqual([]);
  });

  it.each([
    ['contract', { contractVersion: '0.12.0' }, 'host.core_incompatible'],
    ['newer', { meta: { ...META, schemaVersion: '20990101000000_later' } }, 'host.core_newer'],
  ])('L24b §5.22: %s: only the frozen calls are left', async (why, given, code) => {
    const host = await core(given);
    const end = desktop(host);
    end.ssh.online();
    await is(end, 'frozen');
    expect(end.seen).toContain(`frozen ${why}`);
    expect(host.said).toEqual(['version']);
    expect(end.service.current(HOST)).toBeUndefined();
    const session = end.service.frozen(HOST);
    await expect(session?.ready).rejects.toMatchObject({ code });
    expect((await session?.call.system.v1.version({}))?.coreVersion).toBe('1.0.0');

    // Somebody updated the host. The way out is not a wait.
    Object.assign(host.given, { contractVersion: '0.11.0', meta: META });
    end.service.retry(HOST);
    await is(end, 'linked');
  });

  it('L24b §4.4: gives up after three failed starts, until a person asks', async () => {
    const start = vi.fn(() => Promise.reject(new KodaError('host.install_failed')));
    const end = desktop({ port: undefined }, { start });
    end.ssh.online();
    await is(end, 'absent');
    desk.advance(1_000);
    await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(2));
    await is(end, 'absent');
    desk.advance(2_000);
    await is(end, 'core_down');
    expect(end.service.status(HOST).error).toBe('host.core_down');
    desk.advance(600_000);
    end.service.nudge();
    expect(start).toHaveBeenCalledTimes(3);
    end.service.retry(HOST);
    await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(4));
  });

  it('L24b §5.28: a step that fails ends the link, and the next one starts again', async () => {
    const host = await core();
    const end = desktop(host);
    const run = vi.fn(() => Promise.reject(new KodaError('rpc.timeout')));
    end.service.step({ number: 4, name: 'runs', run });
    end.ssh.online();
    await is(end, 'absent');
    expect(end.service.status(HOST).error).toBe('rpc.timeout');
    run.mockImplementation(() => Promise.resolve() as never);
    desk.advance(1_000);
    await is(end, 'linked');
    await end.service.current(HOST)?.ready;
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('ends with the SSH connection and comes back with the next one', async () => {
    const host = await core();
    const end = desktop(host);
    end.ssh.online();
    await is(end, 'linked');
    const before = end.service.current(HOST);
    end.ssh.offline();
    await is(end, 'absent');
    expect(before?.signal.aborted).toBe(true);
    end.ssh.online();
    await is(end, 'linked');
    expect(end.service.current(HOST)).not.toBe(before);
  });
});
