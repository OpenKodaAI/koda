import { expect, it, vi } from 'vitest';
import { FakeClock, KodaError } from '../../kernel';
import { createTakeoverView, type TakenPage } from '../../computer';
import { createHostScreen } from './screen';

const ID = 'cus_01JM0CK0000000000000000001' as const;
const OTHER = 'cus_01JM0CK0000000000000000002' as const;
const signal = new AbortController().signal;

function world() {
  const live = { state: 'taken_over', watchers: new Set<() => void>() };
  const sent: unknown[] = [];
  let shown: { jpeg: string; n: number; at: number; widthPx: number; heightPx: number } | null =
    null;
  let changed = () => {};
  let went = 0;
  let asks: ReturnType<TakenPage['asks']> = { dialog: null, fileRefused: false };
  const view = createTakeoverView({
    ...{ clock: new FakeClock(), logger: { debug: vi.fn() } as never },
    pages: {
      session(id) {
        if (id !== ID || live.state !== 'taken_over')
          throw new KodaError('computer.not_taken_over');
        return { id, watchers: live.watchers, taken: () => live.state === 'taken_over' };
      },
      page(_id, news) {
        changed = news;
        return {
          frame: () => shown,
          asks: () => asks,
          taken: () => void (went += 1),
          send: (event) => Promise.resolve(void sent.push(event)),
          stop: () => undefined,
        };
      },
    },
  });
  const arrived: ((there: boolean) => void)[] = [];
  const sessions = {
    get: (id: string) => (id === ID ? ({ state: live.state } as never) : undefined),
    end: vi.fn(() => Promise.resolve()),
    resume: vi.fn(() => Promise.resolve()),
    takeOverDone: vi.fn(() => Promise.resolve()),
  };
  const screen = createHostScreen({
    ...{ view, sessions },
    arrived: () => new Promise((resolve) => arrived.push(resolve)),
  });
  return {
    ...{ live, sent, screen, sessions, arrived },
    went: () => went,
    ask(next: typeof asks) {
      asks = next;
      changed();
    },
    paint(bytes: Buffer, n: number) {
      shown = { jpeg: bytes.toString('base64'), n, at: n, widthPx: 1_280, heightPx: 800 };
      changed();
    },
  };
}
type Watch = AsyncGenerator<{ type: string; items: { seq: number; jpeg: Uint8Array }[] }>;
const click = { kind: 'text' as const, text: 'x' };

it('L23 §5.11: the browser makes the next picture when the last one has arrived', async () => {
  const w = world();
  const watch = w.screen.screencast({ sessionId: ID }, { signal }) as unknown as Watch;
  const first = watch.next();
  // Larger than one message of the link may be.
  const large = Buffer.alloc(300_000, 7);
  await vi.waitFor(() => w.paint(large, 1));
  const parts = [(await first).value, (await watch.next()).value].map(({ items }) => items[0]);
  expect(parts).toMatchObject([{ final: false }, { final: true, width: 1_280 }]);
  expect(Buffer.concat(parts.map(({ jpeg }) => jpeg)).equals(large)).toBe(true);
  const next = watch.next();
  await vi.waitFor(() => expect(w.arrived).toHaveLength(1));
  expect(w.went()).toBe(0);
  // Two more are painted meanwhile. The desktop sees only the newest one.
  w.paint(Buffer.from('second'), 2);
  w.paint(Buffer.from('third'), 3);
  w.arrived[0]?.(true);
  const [item] = (await next).value.items;
  expect(Buffer.from(item?.jpeg ?? []).toString()).toBe('third');
  expect(w.went()).toBe(1);
  // The link stands still: the view ends, and the desktop asks again when it is back.
  const last = watch.next();
  await vi.waitFor(() => expect(w.arrived).toHaveLength(2));
  w.arrived[1]?.(false);
  expect(await last).toEqual({ done: true, value: undefined });
});

it('L24b §3.2: nothing goes in or out for a session that nobody took over', async () => {
  const w = world();
  w.live.state = 'active';
  const refused = { code: 'computer.not_taken_over' };
  expect(() => w.screen.screencast({ sessionId: ID }, { signal })).toThrow(
    expect.objectContaining(refused),
  );
  const input = { inputId: 'x'.repeat(16), event: click };
  await expect(w.screen.input({ sessionId: ID, ...input }, { signal })).rejects.toMatchObject(
    refused,
  );
  // Taken over, but nobody sees the page.
  w.live.state = 'taken_over';
  await expect(w.screen.input({ sessionId: ID, ...input }, { signal })).rejects.toMatchObject(
    refused,
  );
  expect(w.sent).toEqual([]);
});

it('L24b §3.2: a control sets a state, so a repeat changes nothing', async () => {
  const w = world();
  const control = (action: 'done' | 'stop' | 'resume', sessionId: typeof ID | typeof OTHER = ID) =>
    w.screen.control({ sessionId, controlId: 'c'.repeat(16), action }, { signal });
  await control('done');
  await control('resume');
  w.live.state = 'active';
  await control('done');
  await control('resume');
  expect(w.sessions.takeOverDone).toHaveBeenCalledTimes(1);
  expect(w.sessions.resume).not.toHaveBeenCalled();
  await control('stop');
  expect(w.sessions.end).toHaveBeenCalledWith(ID, 'stopped_by_user');
  await expect(control('stop', OTHER)).rejects.toMatchObject({ code: 'computer.not_found' });
});

it('L23 §5.8: a question of the page goes out before any picture, and its answer comes in', async () => {
  const w = world();
  const watch = w.screen.screencast({ sessionId: ID }, { signal }) as unknown as AsyncGenerator<{
    items: object[];
  }>;
  const first = watch.next();
  const dialog = { id: '1', kind: 'confirm' as const, text: 'Delete the draft?' };
  await vi.waitFor(() => w.ask({ dialog, fileRefused: false }));
  expect((await first).value.items).toEqual([{ dialog, fileRefused: false }]);
  const input = { sessionId: ID, inputId: 'x'.repeat(16) };
  // The page takes nothing else until it has its answer.
  await w.screen.input({ ...input, event: click }, { signal });
  const answer = { kind: 'dialog' as const, id: '1', accept: true };
  await w.screen.input({ ...input, inputId: 'y'.repeat(16), event: answer }, { signal });
  expect(w.sent).toEqual([answer]);
  const next = watch.next();
  w.ask({ dialog: null, fileRefused: true });
  // Without a picture and a question there is nothing to show yet.
  w.paint(Buffer.from('page'), 1);
  expect((await next).value.items).toEqual([{ dialog: null, fileRefused: true }]);
  expect((await watch.next()).value.items).toMatchObject([{ final: true }]);
  await watch.return(undefined);
});
