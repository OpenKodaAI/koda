import { describe, expect, it, vi } from 'vitest';
import { FakeClock, KodaError } from '../../kernel';
import { createFillStore, type SentFill } from './fills';
import { createHostVault } from './vault';

/** The values that a desktop sends for one field of a page here (L24b §5.20, L23 §5.11). */

const REF = 'secret://sec_1';
const sent = (more: Partial<SentFill> = {}): SentFill => ({
  ...{ ref: REF, value: 'canary-pass-77', ttlMs: 30_000, fillCallId: 'stp_1' },
  ...more,
});
const refused = { code: 'rpc.forbidden' };
const caught = (work: () => unknown) => {
  try {
    work();
  } catch (error) {
    return error;
  }
  return undefined;
};

describe('the values of a fill on a host', () => {
  it('L24b §5.20: takes a value only for the call that waits, in its run and for its entry', () => {
    const store = createFillStore({ clock: new FakeClock() });
    // An answer without a question.
    expect(caught(() => store.accept('run_1', [sent()]))).toMatchObject(refused);
    const call = store.expect('stp_1', { runId: 'run_1', ref: REF });
    const wrong: [string, SentFill][] = [
      ['run_2', sent()],
      ['run_1', sent({ ref: 'secret://sec_2' })],
      ['run_1', sent({ fillCallId: 'stp_2' })],
      ['run_1', sent({ fillCallId: undefined })],
    ];
    for (const [runId, one] of wrong)
      expect(caught(() => store.accept(runId, [one]))).toMatchObject(refused);
    // Two values for one field: neither is kept.
    expect(caught(() => store.accept('run_1', [sent(), sent()]))).toMatchObject(refused);
    expect(call.take()).toBeUndefined();
    store.accept('run_1', [sent()]);
    expect(call.take()).toBe('canary-pass-77');
  });

  it('L24b AC 84: one name is used once, also after its value was taken', () => {
    const store = createFillStore({ clock: new FakeClock() });
    const call = store.expect('stp_1', { runId: 'run_1', ref: REF });
    store.accept('run_1', [sent()]);
    expect(caught(() => store.accept('run_1', [sent({ value: 'other' })]))).toMatchObject(refused);
    expect(call.take()).toBe('canary-pass-77');
    expect(call.take()).toBeUndefined();
    expect(caught(() => store.accept('run_1', [sent()]))).toMatchObject(refused);
    call.end();
    expect(caught(() => store.accept('run_1', [sent()]))).toMatchObject(refused);
  });

  it('L24b AC 87: a value is gone 30 s after it came, by the clock of this host', () => {
    const clock = new FakeClock();
    const store = createFillStore({ clock });
    const from = vi.spyOn(Buffer, 'from');
    const call = store.expect('stp_1', { runId: 'run_1', ref: REF });
    // Longer than Koda ever says: the limit is the one of this host.
    store.accept('run_1', [sent({ ttlMs: 600_000 })]);
    const bytes = from.mock.results.at(-1)?.value as Buffer;
    from.mockRestore();
    clock.advance(29_999);
    expect(bytes.toString()).toBe('canary-pass-77');
    clock.advance(1);
    expect(bytes.every((byte) => byte === 0)).toBe(true);
    expect(call.take()).toBeUndefined();
  });
});

function world(answer: () => Promise<unknown>) {
  const clock = new FakeClock();
  const fills = createFillStore({ clock });
  const news: string[] = [];
  const primed: unknown[] = [];
  const fill = vi.fn((_call: object, _asked: object) => answer());
  const vault = createHostVault({
    fills,
    home: { fill } as never,
    redactor: { prime: (...given) => void primed.push(given) },
    asked: (_runId, _callId, state) => void news.push(state),
  });
  const input = {
    ...{ ref: REF, field: 'password' as const, runId: 'run_1', callId: 'stp_1' },
    ...{ origin: 'https://shop.example', frameOrigin: 'https://pay.example' },
    signal: new AbortController().signal,
  };
  const at = { agentId: 'agt_1', ref: REF, field: 'password' as const, scopeId: 'page:stp_1' };
  const take = (frameOrigin = 'https://pay.example') =>
    vault.resolve({ ...at, frameOrigin, callId: 'stp_1' });
  return { clock, fills, fill, vault, input, take, news, primed };
}

describe('the vault of a host', () => {
  it('L23 AC 31: asks for one field, and has the value for that field and site alone', async () => {
    const w: ReturnType<typeof world> = world(async () => {
      w.fills.accept('run_1', [sent()]);
      return Promise.resolve({ status: 'filled_sent' });
    });
    const value = await w.vault.asking!(w.input, async () => {
      // The frame shows another site since the person said yes.
      await expect(w.take('https://evil.example')).rejects.toMatchObject({
        code: 'browser.credential_origin_mismatch',
      });
      return w.take();
    });
    expect(value).toBe('canary-pass-77');
    expect(w.fill).toHaveBeenCalledTimes(1);
    expect(w.fill.mock.calls[0]?.[1]).toEqual({
      ...{ secretRef: REF, fields: ['password'] },
      ...{ origin: 'https://shop.example', frameOrigin: 'https://pay.example' },
    });
    expect(w.news).toEqual(['requested', 'allowed']);
    expect(w.primed).toEqual([['page:stp_1', ['canary-pass-77'], 'filled:password']]);
    await expect(w.take()).rejects.toMatchObject({ code: 'browser.credential_origin_mismatch' });
  });

  it('L24b AC 87: a value that came is not used when the desktop said no', async () => {
    const no = { status: 'denied', code: 'computer.secret_not_on_host' };
    const w: ReturnType<typeof world> = world(() => {
      w.fills.accept('run_1', [sent()]);
      return Promise.resolve(no);
    });
    const work = vi.fn();
    await expect(w.vault.asking!(w.input, work)).rejects.toMatchObject({ code: no.code });
    expect(work).not.toHaveBeenCalled();
    expect(w.news).toEqual(['requested', 'denied']);
  });

  it('L23 §5.11: a yes without a value, or with one that is too old, fills nothing', async () => {
    const w: ReturnType<typeof world> = world(() => {
      w.fills.accept('run_1', [sent()]);
      return Promise.resolve({ status: 'filled_sent' });
    });
    const late = w.vault.asking!(w.input, () => {
      w.clock.advance(30_000);
      return w.take();
    });
    await expect(late).rejects.toMatchObject({ code: 'computer.secret_not_on_host' });
    const none = world(() => Promise.resolve({ status: 'filled_sent' }));
    await expect(none.vault.asking!(none.input, () => none.take())).rejects.toMatchObject({
      code: 'computer.secret_not_on_host',
    });
  });

  it('L23 AC 31: without a link nobody is asked, and a code that is unknown here is no surprise', async () => {
    const away = world(() => Promise.reject(new KodaError('host.home_unreachable')));
    await expect(away.vault.asking!(away.input, () => away.take())).rejects.toMatchObject({
      code: 'computer.secret_not_on_host',
    });
    const odd = world(() => Promise.resolve({ status: 'denied', code: 'from.the_future' }));
    await expect(odd.vault.asking!(odd.input, () => odd.take())).rejects.toMatchObject({
      code: 'computer.secret_not_on_host',
    });
    const origin = 'browser.credential_origin_mismatch';
    const known = world(() => Promise.resolve({ status: 'denied', code: origin }));
    await expect(known.vault.asking!(known.input, () => known.take())).rejects.toMatchObject({
      code: origin,
    });
  });
});
