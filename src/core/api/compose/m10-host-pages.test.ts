import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ForwardLoan } from '../../hosts';
import { hostPages } from './m10-host-pages';

const HOST = 'hst_01JM0CK0000000000000000001';
const OTHER = 'hst_01JM0CK0000000000000000002';
const page = (port = 3_000, address = '127.0.0.1') => ({ address, port });

let lent: { hostId: string; remotePort: number; localPort: number; owner: string; close(): void }[];
let next: number[];
let own: number[];
let samples: { hostId: string; worktreeId?: string; ports: { port: number; state: string }[] }[];

const lend = vi.fn((loan: ForwardLoan) => {
  const localPort = next.shift() ?? 40_000 + lent.length;
  const made = {
    ...{ hostId: loan.hostId, remotePort: loan.remotePort, localPort, owner: loan.owner },
    close: () => void (lent = lent.filter((one) => one !== made)),
  };
  lent.push(made);
  loan.signal?.addEventListener('abort', made.close, { once: true });
  return Promise.resolve(made);
});
const pages = () =>
  hostPages({
    forwards: { lend, all: () => lent as never },
    listeners: () => samples as never,
    ownPorts: () => own,
  });

beforeEach(() => {
  lent = [];
  next = [];
  own = [];
  samples = [{ hostId: HOST, ports: [{ port: 3_000, state: 'listening' }] }];
  lend.mockClear();
});

describe('the pages of a host in the browser here (L23 §5.11)', () => {
  it('L23 AC 29: lends a port that the host listens on, once for all that ask', async () => {
    const { reach } = pages();
    const run = new AbortController();
    const [one, two] = await Promise.all([
      reach(HOST, undefined, page(), run.signal),
      reach(HOST, undefined, page(3_000, '::1'), run.signal),
    ]);
    expect(one).toMatchObject({ port: 40_000 });
    expect(two).toBe(one);
    expect(lend).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ hostId: HOST, remotePort: 3_000, owner: 'work' }),
    );
  });

  it('L23 AC 29: another port, address, host or checkout gets nothing', async () => {
    samples = [
      { hostId: HOST, worktreeId: 'wtr_1', ports: [{ port: 3_000, state: 'listening' }] },
      { hostId: HOST, ports: [{ port: 3_001, state: 'unavailable' }] },
    ];
    const { reach } = pages();
    const { signal } = new AbortController();
    for (const [host, tree, target] of [
      [HOST, 'wtr_1', page(3_002)],
      [HOST, 'wtr_1', page(3_001)],
      [HOST, 'wtr_1', page(3_000, '192.168.1.4')],
      [HOST, 'wtr_2', page()],
      [HOST, undefined, page()],
      [OTHER, 'wtr_1', page()],
    ] as const)
      expect(await reach(host, tree, target, signal)).toBe(false);
    expect(await reach(HOST, 'wtr_1', page(), AbortSignal.abort())).toBe(false);
    expect(lend).not.toHaveBeenCalled();
    expect(await reach(HOST, 'wtr_1', page(), signal)).toMatchObject({ port: 40_000 });
  });

  it('L23 AC 29: a port of Koda is refused as the one that is named and as the one that is dialled', async () => {
    const { reach } = pages();
    const { signal } = new AbortController();
    own = [3_000];
    expect(await reach(HOST, undefined, page(), signal)).toBe(false);
    expect(lend).not.toHaveBeenCalled();
    own = [7_317];
    next = [7_317];
    expect(await reach(HOST, undefined, page(), signal)).toBe(false);
    expect(lent).toEqual([]);
    // The listener of a forward that a person opened is not a port of Koda.
    lent = [
      { hostId: HOST, remotePort: 3_000, localPort: 3_000, owner: 'user', close: () => undefined },
    ];
    own = [3_000];
    expect(await reach(HOST, undefined, page(), signal)).toMatchObject({ port: 40_001 });
  });

  it('L23 AC 29: the loan ends with the last run that asked, and with the host', async () => {
    const { reach } = pages();
    const [first, second] = [new AbortController(), new AbortController()];
    const loan = await reach(HOST, undefined, page(), first.signal);
    await reach(HOST, undefined, page(), second.signal);
    if (!loan) throw new Error('refused');
    first.abort();
    expect(loan.live()).toBe(true);
    second.abort();
    expect(loan.live()).toBe(false);
    expect(lent).toEqual([]);

    const third = new AbortController();
    const before = await reach(HOST, undefined, page(), third.signal);
    // The link is lost. The number may belong to a program of this computer now.
    for (const one of lent) one.close();
    expect(before && before.live()).toBe(false);
    next = [40_077];
    expect(await reach(HOST, undefined, page(), third.signal)).toMatchObject({ port: 40_077 });
    lend.mockRejectedValueOnce(new Error('away'));
    for (const one of lent) one.close();
    expect(await reach(HOST, undefined, page(), third.signal)).toBe(false);
  });
});
