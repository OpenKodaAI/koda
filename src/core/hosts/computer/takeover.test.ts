import { setImmediate } from 'node:timers/promises';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { FakeClock } from '../../kernel';
import type { CoreSession } from '../link/ports';
import { MAX_PICTURE_BYTES, pictureJoiner, type Piece } from './pictures';
import { createHostPages } from './takeover';

const jpeg = (body: string) =>
  new Uint8Array(
    Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.from(body), Buffer.from([0xff, 0xd9])]),
  );
const piece = (seq: number, bytes: Uint8Array, final = true): Piece =>
  ({ jpeg: bytes, final, width: 800, height: 600, seq }) as Piece;

describe('pictures of a host', () => {
  it('L23 §5.11: puts the pieces of one picture together', () => {
    const join = pictureJoiner();
    const whole = jpeg('abcdef');
    expect(join(piece(1, whole.slice(0, 5), false))).toBeUndefined();
    expect(join(piece(1, whole.slice(5)))).toEqual({
      ...{ width: 800, height: 600, jpeg: Buffer.from(whole) },
    });
    expect(join(piece(4, jpeg('next')))).toMatchObject({ width: 800 });
  });

  it.each<[string, Piece[]]>([
    ['is no JPEG', [piece(1, new Uint8Array(Buffer.from('<svg onload=x>')))]],
    ['ends before its end', [piece(1, jpeg('abc').slice(0, -1))]],
    ['has no bytes', [piece(1, new Uint8Array(), false)]],
    ['mixes two pictures', [piece(1, jpeg('a'), false), piece(2, jpeg('b'))]],
    ['came before', [piece(3, jpeg('a')), piece(3, jpeg('b'))]],
    [
      'never ends',
      Array.from({ length: MAX_PICTURE_BYTES / 262_144 + 1 }, () =>
        piece(1, new Uint8Array(262_144).fill(0xff), false),
      ),
    ],
  ])('L23 §5.11: a picture that %s is refused', (_name, pieces) => {
    const join = pictureJoiner();
    expect(pieces.map((one) => join(one)).at(-1)).toBe('refused');
  });
});

/** A host that sends what it is told to, and hears the inputs. */
function world() {
  const clock = new FakeClock();
  const warn = vi.fn();
  const frames: unknown[] = [];
  let wake: () => void = () => undefined;
  let asked = 0;
  const inputs: { input: { inputId: string; event: unknown }; done: () => void }[] = [];
  const session = {
    signal: new AbortController().signal,
    call: {
      hostlink: {
        computer: {
          async screencast(_input: unknown, { signal }: { signal: AbortSignal }) {
            asked += 1;
            await Promise.resolve();
            return (async function* () {
              signal.addEventListener('abort', () => wake());
              while (!signal.aborted) {
                const next = frames.shift();
                if (next === undefined) await new Promise<void>((resolve) => (wake = resolve));
                else yield next;
              }
            })();
          },
          input: (input: never) =>
            new Promise<void>((done) => inputs.push({ input, done: () => done() })),
        },
      },
    },
  } as unknown as CoreSession;
  let link: CoreSession | undefined = session;
  const changed = vi.fn();
  const open = createHostPages({
    ...{ clock, logger: { warn, debug: vi.fn() } },
    cores: { current: () => link },
  });
  const page = open({ id: 'cus_1', hostId: 'hst_1' }, changed);
  onTestFinished(() => page.stop());
  return {
    ...{ clock, page, warn, inputs, changed },
    asked: () => asked,
    shows(...pieces: Piece[]) {
      for (const one of pieces) frames.push({ type: 'items', items: [one], cursor: one.seq });
      wake();
    },
    asks(next: object) {
      frames.push({ type: 'items', items: [next], cursor: 0 });
      wake();
    },
    cut: () => (link = undefined),
  };
}
const move = {
  ...{ kind: 'mouse' as const, type: 'move' as const, x: 1, y: 1, button: 'none' as const },
  ...{ clickCount: 0, modifiers: [] },
};

describe('the page of a host in a window here', () => {
  it('L23 §5.11: a window that takes nothing gets the newest picture, and the link goes on', async () => {
    const w = world();
    for (let seq = 1; seq <= 40; seq++) w.shows(piece(seq, jpeg(`n${seq}`)));
    await vi.waitFor(() => expect(w.changed).toHaveBeenCalledTimes(40));
    const shown = Buffer.from(w.page.frame()?.jpeg ?? '', 'base64').toString('latin1');
    expect(shown).toContain('n40');
    expect(w.page.frame()).toMatchObject({ widthPx: 800, heightPx: 600, n: 40 });
    w.page.stop();
    expect(w.page.frame()).toBeNull();
  });

  it('L23 §5.11: a host that sends no picture is asked again after a while', async () => {
    const w = world();
    w.shows(piece(1, new Uint8Array(Buffer.from('canary-page'))));
    await vi.waitFor(() => expect(w.warn).toHaveBeenCalledTimes(1));
    expect(JSON.stringify(w.warn.mock.calls)).not.toContain('canary');
    expect(w.page.frame()).toBeNull();
    await setImmediate();
    w.clock.advance(9_000);
    await setImmediate();
    expect(w.asked()).toBe(1);
    w.clock.advance(1_000);
    await vi.waitFor(() => expect(w.asked()).toBe(2));
  });

  it('L24b §3.2: an input has a name that the link takes, and none waits for the one before', async () => {
    const w = world();
    await w.page.send({ kind: 'text', text: 'a' }, 'input-01');
    await w.page.send({ kind: 'text', text: 'b' }, 'input-02');
    await w.page.send({ kind: 'text', text: 'b' }, 'input-02');
    const names = w.inputs.map(({ input }) => input.inputId);
    expect(names[0]).toMatch(/^[0-9a-f]{64}$/);
    expect(names[1]).toBe(names[2]);
    expect(new Set(names).size).toBe(2);
    // The pointer skips places while the host is slow. A key never does.
    for (let i = 0; i < 40; i++) await w.page.send(move, `move-${i}`);
    expect(w.inputs).toHaveLength(16);
    await w.page.send({ kind: 'text', text: 'c' }, 'input-03');
    expect(w.inputs).toHaveLength(17);
  });

  it('L24b §3.2: without the link an input is refused', async () => {
    const w = world();
    w.cut();
    await expect(w.page.send(move, 'input-01')).rejects.toMatchObject({ code: 'host.offline' });
  });

  it('L23 §5.8: a question of the page is shown until its host says otherwise', async () => {
    const w = world();
    const dialog = { id: '7', kind: 'alert', text: 'Saved' };
    w.asks({ dialog, fileRefused: false });
    await vi.waitFor(() => expect(w.page.asks()).toEqual({ dialog, fileRefused: false }));
    expect(w.changed).toHaveBeenCalledTimes(1);
    await w.page.send({ kind: 'dialog', id: '7', accept: true }, 'input-01');
    expect(w.inputs[0]?.input.event).toEqual({ kind: 'dialog', id: '7', accept: true });
    w.asks({ dialog: null, fileRefused: false });
    await vi.waitFor(() => expect(w.page.asks().dialog).toBeNull());
    expect(w.changed).toHaveBeenCalledTimes(2);
  });
});
