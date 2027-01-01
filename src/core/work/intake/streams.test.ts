import { expect, it, onTestFinished } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { KodaError } from '../../kernel';
import type { SourceDefinition } from './ports';
import { fakeVendor, intakeHarness, occurrence, sourceOf } from './testing';

type Stream = NonNullable<SourceDefinition['stream']>;

/** A source whose connection a test opens, feeds and drops. */
function setup() {
  const opened: { cursor: string | null; at: number; events: string[] }[] = [];
  const state = {
    put: undefined as Parameters<Stream['run']>[2] | undefined,
    drop: undefined as (() => void) | undefined,
  };
  const stream: Stream = {
    run(_account, { cursor, events }, put, signal) {
      opened.push({ cursor, at: x.h.clock.now(), events: [...events] });
      return new Promise((resolve, reject) => {
        state.put = put;
        state.drop = () => reject(new KodaError('net.unreachable'));
        signal.addEventListener('abort', () => resolve());
      });
    },
  };
  const x = intakeHarness(migratedTestDb(), [sourceOf('linear', fakeVendor(), { stream })]);
  onTestFinished(() => x.close());
  x.addAccount('linear');
  const drop = async () => {
    state.drop?.();
    await x.flush();
  };
  return {
    x,
    opened,
    drop,
    put: (id: string) => state.put?.([occurrence('comment.created', id)], id),
  };
}

it('L18 §5.7.2: a lost connection opens again, later each time, where it stopped', async () => {
  const { x, opened, drop, put } = setup();
  await x.watch('linear', 'comment.created');
  expect(opened).toMatchObject([{ cursor: null }]);
  const waits: number[] = [];
  const lose = async () => {
    const at = x.h.clock.now();
    const { length } = opened;
    await drop();
    while (opened.length === length) await x.pass(1_000);
    waits.push(Math.round(((opened.at(-1)?.at ?? 0) - at) / 1_000));
  };
  await lose();
  await lose();
  await lose();
  expect(waits).toEqual([2, 4, 8]);
  await put('c1');
  // Something arrived, so the next loss starts from the shortest wait.
  await lose();
  expect(waits.at(-1)).toBe(2);
  await lose();
  expect(opened.at(-1)?.cursor).toBe('c1');
  expect(x.received()).toMatchObject([{ via: 'stream' }]);
});

it('L18 §5.7.2: without a trigger the connection closes, and its position is forgotten', async () => {
  const { x, opened, put } = setup();
  const id = await x.watch('linear', 'comment.created');
  await put('c1');
  const enable = (enabled: boolean) =>
    x.h.service.setEnabled({ id: id as never, enabled }, { principal: 'local-desktop' } as never);
  await enable(false);
  await x.flush();
  await put('c2');
  await x.flush();
  expect(x.received()).toHaveLength(1);
  await enable(true);
  await x.flush();
  expect(opened.map(({ cursor }) => cursor)).toEqual([null, null]);
});
