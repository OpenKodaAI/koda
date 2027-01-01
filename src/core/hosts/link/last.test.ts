import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLogger, FakeClock, KodaError, memorySink } from '../../kernel';
import type { CoreLinkDeps } from './core-link';
import type { CoreSession } from './ports';
import { desktopEnd, fakeCore, HOST, META } from './testing';

/** The last link with a host that Koda leaves (L24b §5.23, R5134). */

const ends: { close(): void }[] = [];
let clock: FakeClock;
beforeEach(() => {
  clock = new FakeClock(1_000);
});
afterEach(() => {
  for (const end of ends.splice(0)) end.close();
});

/** A desktop that is about to leave this host, whose Core is `given`, or absent. */
async function leaving(
  given: Parameters<typeof fakeCore>[2] | undefined,
  patch: Partial<CoreLinkDeps> = {},
) {
  const sink = memorySink();
  const logger = createLogger({ clock, sinks: [sink], level: 'debug' });
  const host = given && (await fakeCore(new FakeClock(1_000), logger, given));
  if (host) ends.push(host);
  const wanted = { is: false };
  const end = desktopEnd(clock, logger, host ?? { port: undefined }, {
    hasCore: () => wanted.is,
    ...patch,
  });
  ends.push({
    close() {
      end.service.stop();
      end.ssh.offline();
    },
  });
  const ran: string[] = [];
  for (const number of [2, 6, 7, 11] as const)
    end.service.step({ number, name: '', run: async () => void ran.push(`${number}`) });
  end.service.parting(async () => void ran.push('the end of its work'));
  const abort = new AbortController();
  const last = () => {
    const link = end.ssh.links.current(HOST);
    if (!link) throw new Error('no link');
    return end.service.last(link, abort.signal);
  };
  const silent = () =>
    sink.records.flatMap(({ msg, ...rest }) =>
      msg === 'a host is left without its last word' ? [(rest as { reason?: string }).reason] : [],
    );
  return { ...end, wanted, ran, last, silent, abort, host };
}
/** A step during which the link ends. */
const over = (end: () => void) => async (session: CoreSession) => {
  end();
  await vi.waitFor(() => expect(session.signal.aborted).toBe(true));
};
const code = (code: string) => expect.objectContaining({ code }) as unknown;

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

describe('the last link with a host', () => {
  it('reads all of it, sends no work, and closes', async () => {
    const end = await leaving({});
    end.ssh.online();
    await end.last();
    expect(end.ran).toEqual(['2', '6', 'the end of its work']);
    expect(end.state()).toBe('absent');
    expect(end.silent()).toEqual([]);
  });

  it('comes after the link that was open', async () => {
    const end = await leaving({});
    end.wanted.is = true;
    end.ssh.online();
    await vi.waitFor(() => expect(end.ran).toContain('11'));
    end.wanted.is = false;
    end.ran.length = 0;
    await end.last();
    expect(end.ran).toEqual(['2', '6', 'the end of its work']);
    expect(end.host?.said.filter((one) => one === 'hello')).toHaveLength(2);
    expect(end.state()).toBe('absent');
  });

  it('R5347: comes after a link that was only on its way', async () => {
    const at = deferred<void>();
    const go = deferred<void>();
    let dials = 0;
    const end: Awaited<ReturnType<typeof leaving>> = await leaving(
      {},
      {
        async dial(link, signal) {
          if ((dials += 1) === 1) {
            at.resolve();
            await go.promise;
          }
          return end.ssh.dial(link, signal);
        },
      },
    );
    end.wanted.is = true;
    end.ssh.online();
    await at.promise;
    end.wanted.is = false;
    const last = end.last();
    go.resolve();
    await last;
    expect(end.ran).toEqual(['2', '6', 'the end of its work']);
    expect(end.host?.said.filter((one) => one === 'hello')).toHaveLength(1);
  });

  it('R5347: does nothing once it was cancelled, whatever answers after that', async () => {
    const end: Awaited<ReturnType<typeof leaving>> = await leaving(
      {},
      {
        async dial(link, signal) {
          const stream = await end.ssh.dial(link, signal);
          end.abort.abort();
          return stream;
        },
      },
    );
    end.ssh.online();
    await expect(end.last()).rejects.toEqual(code('host.offline'));
    expect([end.ran, end.host?.said, end.state()]).toEqual([[], [], 'absent']);
  });

  it('starts a Core that nobody runs, and leaves one that does not start three times', async () => {
    const start = vi.fn(() => Promise.reject(new KodaError('host.install_failed')));
    const end = await leaving(undefined, { start });
    end.ssh.online();
    await end.last();
    expect(start).toHaveBeenCalledTimes(3);
    expect(end.silent()).toEqual(['host.core_down']);
    expect(end.ran).toEqual([]);
  });

  it('asks nothing of a Core with another contract, or with another key', async () => {
    const other = await leaving({ meta: { ...META, schemaVersion: '20991231000000_later' } });
    other.ssh.online();
    await other.last();
    expect([other.ran, other.silent()]).toEqual([[], ['1.0.0']]);

    const stranger = await leaving({ key: new Uint8Array(32) });
    stranger.ssh.online();
    await stranger.last();
    expect([stranger.ran, stranger.silent()]).toEqual([[], ['host.link_auth_failed']]);
    expect(stranger.seen).toContain('refused');
  });

  it('is not over when another desktop is there, a step fails, or the connection ends', async () => {
    const busy = await leaving({ closeWith: 4409 });
    busy.ssh.online();
    await expect(busy.last()).rejects.toEqual(code('host.link_busy'));

    const failed = await leaving({});
    failed.service.step({
      number: 4,
      name: '',
      run: () => Promise.reject(new KodaError('rpc.timeout')),
    });
    failed.ssh.online();
    await expect(failed.last()).rejects.toEqual(code('rpc.timeout'));

    const cut = await leaving({});
    cut.service.step({ number: 5, name: '', run: over(() => cut.ssh.offline()) });
    cut.ssh.online();
    await expect(cut.last()).rejects.toEqual(code('host.offline'));

    const given = await leaving({});
    given.service.step({ number: 5, name: '', run: over(() => given.abort.abort()) });
    given.ssh.online();
    await expect(given.last()).rejects.toEqual(code('host.offline'));
    for (const { silent, state } of [busy, failed, cut, given])
      expect([silent(), state()]).toEqual([[], 'absent']);
  });
});
