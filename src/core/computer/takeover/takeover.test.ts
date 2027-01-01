import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import { FakeClock, KodaError } from '../../kernel';
import { createPageQuestions } from '../tools/page-questions';
import { createTakeoverView, takenPagesHere } from './index';

const ID = 'cus_01JM0CK0000000000000000001';

function world() {
  const clock = new FakeClock();
  const page = (id: string) => {
    const emitter = new EventEmitter();
    const sent: { method: string; params: unknown }[] = [];
    const cdp = Object.assign(emitter, {
      send: vi.fn((method: string, params: unknown) => {
        sent.push({ method, params });
        return Promise.resolve({});
      }),
    });
    return {
      id,
      cdp,
      sent,
      paint(data: string, deviceWidth = 1_280, deviceHeight = 800) {
        emitter.emit('Page.screencastFrame', {
          data,
          sessionId: sent.length,
          metadata: { deviceWidth, deviceHeight },
        });
      },
      inputs: () => sent.filter(({ method }) => method.startsWith('Input.')),
    };
  };
  const pages = { first: page('1'), second: page('2') };
  let front = pages.first;
  const live = {
    id: ID,
    kind: 'browser',
    actor: { runId: 'run_1' },
    row: { state: 'taken_over' },
    watchers: new Set<() => void>(),
  };
  const debug = vi.fn();
  const questions = createPageQuestions();
  const view = createTakeoverView({
    clock,
    logger: { debug } as never,
    pages: takenPagesHere({
      clock,
      machine: {
        need: (id: string) => {
          if (id !== ID) throw new KodaError('computer.not_found');
          return live as never;
        },
      },
      pages: {
        active: () => ({ id: front.id }) as never,
        cdp: () => Promise.resolve(front.cdp as never),
      },
      questions,
    }),
  });
  return {
    clock,
    ...pages,
    live,
    questions,
    view,
    debug,
    show: (next: typeof front) => (front = next),
    done() {
      live.row.state = 'active';
      for (const wake of live.watchers) wake();
    },
  };
}
const open = (w: ReturnType<typeof world>, client: string) =>
  w.view.open(ID, client, new AbortController().signal);
const text = (value: string) => ({ kind: 'text' as const, text: value });

it('R4452: the first viewer gets the picture and the input, the second gets the time only', async () => {
  const w = world();
  const [one, two] = [open(w, 'one'), open(w, 'two')];
  const [first, second] = [one.next(), two.next()];
  await vi.waitFor(() => expect(w.first.sent.at(-1)?.method).toBe('Page.startScreencast'));
  w.first.paint('JPEG-1');
  expect((await first).value).toMatchObject({ items: [{ jpeg: 'JPEG-1', widthPx: 1_280 }] });
  expect((await second).value).toMatchObject({ items: [{ jpeg: null, widthPx: 1_280 }] });
  await expect(w.view.input(ID, 'two', 'input-1', text('x'))).rejects.toMatchObject({
    code: 'computer.not_taken_over',
  });
  // The first one leaves, and the take-over goes on with the other one.
  const after = two.next();
  await one.return(undefined);
  expect((await after).value).toMatchObject({ items: [{ jpeg: 'JPEG-1' }] });
  expect(w.live.row.state).toBe('taken_over');
  await w.view.input(ID, 'two', 'input-2', text('x'));
  expect(w.first.inputs()).toHaveLength(1);
});

it('L23 §5.8: an input scales to the page, goes once, and is in no log', async () => {
  const w = world();
  const stream = open(w, 'one');
  const first = stream.next();
  await vi.waitFor(() => expect(w.first.sent.at(-1)?.method).toBe('Page.startScreencast'));
  w.first.paint('JPEG', 2_560, 1_600);
  expect((await first).value).toMatchObject({ items: [{ widthPx: 1_280, heightPx: 800 }] });
  const down = {
    kind: 'mouse' as const,
    type: 'down' as const,
    x: 100,
    y: 50,
    button: 'left' as const,
    clickCount: 1,
    modifiers: ['shift' as const],
  };
  await w.view.input(ID, 'one', 'input-1', down);
  await w.view.input(ID, 'one', 'input-1', down);
  expect(w.first.inputs()).toMatchObject([
    { params: { x: 200, y: 100, type: 'mousePressed', modifiers: 8 } },
  ]);
  w.first.cdp.send.mockRejectedValueOnce(new Error('typed hunter2'));
  await w.view.input(ID, 'one', 'input-2', text('hunter2'));
  expect(JSON.stringify(w.debug.mock.calls)).not.toContain('hunter2');
});

it('L23 §5.8: the picture follows the page that is in front, such as a sign-in window', async () => {
  const w = world();
  const stream = open(w, 'one');
  const first = stream.next();
  await vi.waitFor(() => expect(w.first.sent.at(-1)?.method).toBe('Page.startScreencast'));
  w.first.paint('A');
  await first;
  w.show(w.second);
  const next = stream.next();
  w.clock.advance(500);
  await vi.waitFor(() => expect(w.second.sent.at(-1)?.method).toBe('Page.startScreencast'));
  expect(w.first.sent.at(-1)?.method).toBe('Page.stopScreencast');
  // A late picture of the old page does not show.
  w.first.paint('old');
  w.second.paint('B');
  expect((await next).value).toMatchObject({ items: [{ jpeg: 'B' }] });
});

it('L23 AC 9: the view ends with the take-over, and neither view nor input starts without one', async () => {
  const w = world();
  const stream = open(w, 'one');
  const first = stream.next();
  await vi.waitFor(() => expect(w.first.sent.at(-1)?.method).toBe('Page.startScreencast'));
  w.done();
  expect((await first).value).toEqual({ type: 'end', reason: 'completed' });
  expect(await stream.next()).toEqual({ value: undefined, done: true });
  await vi.waitFor(() => expect(w.first.sent.at(-1)?.method).toBe('Page.stopScreencast'));
  expect(() => open(w, 'one')).toThrow(
    expect.objectContaining({ code: 'computer.not_taken_over' }),
  );
  await expect(w.view.input(ID, 'one', 'input-1', text('x'))).rejects.toMatchObject({
    code: 'computer.not_taken_over',
  });
  expect(() => w.view.open('cus_none', 'one', new AbortController().signal)).toThrow(
    expect.objectContaining({ code: 'computer.not_found' }),
  );
});

/** A dialog as the library gives it. The page that opened it stands still until the answer. */
function dialog(kind: string, message: string, initial = '') {
  const said: string[] = [];
  const answered = (what: string) => {
    said.push(what);
    return Promise.resolve();
  };
  return {
    said,
    dialog: {
      type: () => kind,
      message: () => message,
      defaultValue: () => initial,
      accept: (text?: string) => answered(`yes ${text ?? '-'}`),
      dismiss: () => answered('no'),
    } as never,
  };
}
const PAGE = {} as never;
const yes = (id: string, words?: string) => ({
  kind: 'dialog' as const,
  id,
  accept: true,
  ...(words === undefined ? {} : { text: words }),
});

it('R5225: a dialog shows for the first viewer alone, also before any picture, and takes its answer', async () => {
  const w = world();
  const [one, two] = [open(w, 'one'), open(w, 'two')];
  const [first, second] = [one.next(), two.next()];
  const ask = dialog('prompt', 'Your name?', 'Ada');
  w.questions.add('run_1', PAGE, ask.dialog);
  const { value } = await first;
  expect(value).toMatchObject({
    items: [{ jpeg: null, dialog: { kind: 'prompt', text: 'Your name?', defaultText: 'Ada' } }],
  });
  const id = (value as { items: { dialog: { id: string } }[] }).items[0]?.dialog.id ?? '';
  await expect(w.view.input(ID, 'two', 'input-1', yes(id))).rejects.toMatchObject({
    code: 'computer.not_taken_over',
  });
  await w.view.input(ID, 'one', 'input-2', yes('another'));
  expect(ask.said).toEqual([]);
  await w.view.input(ID, 'one', 'input-3', yes(id, 'Grace'));
  await w.view.input(ID, 'one', 'input-4', yes(id, 'Grace'));
  expect(ask.said).toEqual(['yes Grace']);

  // The second viewer sees nothing of it.
  await vi.waitFor(() => expect(w.first.sent.at(-1)?.method).toBe('Page.startScreencast'));
  w.first.paint('A');
  const other = (await second).value as { items: object[] };
  expect(other.items[0]).not.toHaveProperty('dialog');
});

it('R5225: a click that opened a dialog does not hold the answer, and the page gets nothing meanwhile', async () => {
  const w = world();
  const stream = open(w, 'one');
  const first = stream.next();
  await vi.waitFor(() => expect(w.first.sent.at(-1)?.method).toBe('Page.startScreencast'));
  w.first.paint('A');
  await first;
  const ask = dialog('confirm', 'Delete it?');
  // The browser ends the click only after the answer.
  w.first.cdp.send.mockImplementationOnce(() => new Promise(() => undefined));
  const clicked = w.view.input(ID, 'one', 'input-1', text('x'));
  await vi.waitFor(() =>
    expect(w.first.cdp.send).toHaveBeenCalledWith('Input.insertText', { text: 'x' }),
  );
  w.questions.add('run_1', PAGE, ask.dialog);
  await clicked;
  await w.view.input(ID, 'one', 'input-2', text('typed at the dialog'));
  expect(w.first.inputs()).toHaveLength(0);
  const item = (await stream.next()).value as { items: { dialog: { id: string } }[] };
  await w.view.input(ID, 'one', 'input-3', {
    kind: 'dialog',
    id: item.items[0]?.dialog.id ?? '',
    accept: false,
  });
  expect(ask.said).toEqual(['no']);
});

it('R5225: the end of a take-over says no to what is open', () => {
  const w = world();
  const [one, two] = [dialog('confirm', 'a'), dialog('alert', 'b')];
  w.questions.add('run_1', PAGE, one.dialog);
  w.questions.add('run_1', PAGE, two.dialog);
  w.questions.refuseFile('run_1');
  expect(w.questions.of('run_1').fileRefused).toBe(true);
  w.questions.end('run_1');
  expect([one.said, two.said]).toEqual([['no'], ['no']]);
  expect(w.questions.of('run_1')).toEqual({ dialog: null, fileRefused: false });
});
