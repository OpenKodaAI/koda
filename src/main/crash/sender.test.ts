import { describe, expect, it, vi } from 'vitest';
import { FakeMainClock } from '../fake-core.test-support';
import type { Outbox } from './outbox';
import { createSender, type Answer } from './sender';
import { freshState } from './state';

const HOUR = 3_600_000;
const settle = async () => {
  for (let turn = 0; turn < 500; turn += 1) await Promise.resolve();
};

function setup(ids: string[], answer: (id: string) => Answer | 'nobody' | 'waits') {
  const clock = new FakeMainClock();
  const box = new Map(ids.map((id) => [id, `envelope ${id}`]));
  const outbox: Outbox = {
    list: () => Promise.resolve([...box.keys()].sort()),
    read: (id) => Promise.resolve(box.get(id)),
    remove: (id) => Promise.resolve(void box.delete(id)),
    add: () => Promise.resolve(true),
    clear: () => Promise.resolve(box.clear()),
  };
  const sent: { id: string; at: number }[] = [];
  const state = freshState(clock.now());
  const signals: AbortSignal[] = [];
  const headers = vi.fn();
  const start = () =>
    createSender(
      {
        ...{ clock, outbox, state, client: 'koda/1.0.0', save: () => Promise.resolve() },
        post(url, sentHeaders, body, signal) {
          const id = body.replace('envelope ', '');
          sent.push({ id, at: clock.now() });
          headers(url, sentHeaders);
          signals.push(signal);
          const told = answer(id);
          if (told === 'nobody') return Promise.reject(new Error('refused'));
          if (told !== 'waits') return Promise.resolve(told);
          return new Promise((_, reject) => {
            signal.addEventListener('abort', () => reject(new Error('aborted')));
          });
        },
      },
      { url: 'https://s.example/api/1/envelope/', host: 's.example', key: 'k1' },
    );
  const pass = async (ms: number) => {
    clock.advance(ms);
    await settle();
  };
  return { clock, box, sent, state, start, pass, signals, headers };
}

describe('crash sender', () => {
  it('L29 §5.9.2: sends each report once and deletes it after a 2xx', async () => {
    const t = setup(['a', 'b'], () => ({ status: 202 }));
    const sender = t.start();
    await settle();
    expect(t.sent.map(({ id }) => id)).toEqual(['a', 'b']);
    expect([t.box.size, t.state.lastSentAt, t.state.lastError]).toEqual([0, 1_000_000, undefined]);
    expect(t.headers.mock.calls[0]).toEqual([
      'https://s.example/api/1/envelope/',
      {
        'content-type': 'application/x-sentry-envelope',
        'x-sentry-auth': 'Sentry sentry_version=7, sentry_client=koda/1.0.0, sentry_key=k1',
      },
    ]);
    // The Core left one when it died.
    t.box.set('c', 'envelope c');
    await t.pass(5 * 60_000);
    expect(t.sent.map(({ id }) => id)).toEqual(['a', 'b', 'c']);
    await sender.stop();
  });

  it('L29 §5.9.2: sends ten in an hour, also when the app starts again', async () => {
    const ids = Array.from({ length: 25 }, (_, index) => String(index + 10));
    const t = setup(ids, () => ({ status: 200 }));
    const first = t.start();
    await settle();
    expect(t.sent).toHaveLength(10);
    await first.stop();
    const second = t.start();
    await settle();
    expect(t.sent).toHaveLength(10);
    await t.pass(HOUR - 1);
    expect(t.sent).toHaveLength(10);
    await t.pass(1);
    expect(t.sent).toHaveLength(20);
    await second.stop();
  });

  it('L29 §6: tries again later and later, and keeps what the server said', async () => {
    let status: number | 'nobody' = 503;
    const t = setup(['a'], () => (status === 'nobody' ? 'nobody' : { status }));
    const sender = t.start();
    await settle();
    expect([t.sent.length, t.state.lastError]).toEqual([1, { status: 503 }]);
    status = 'nobody';
    await t.pass(59_999);
    expect(t.sent).toHaveLength(1);
    await t.pass(1);
    expect([t.sent.length, t.state.lastError]).toEqual([2, { status: null }]);
    await t.pass(119_999);
    expect(t.sent).toHaveLength(2);
    status = 200;
    await t.pass(1);
    expect([t.sent.length, t.state.lastError, t.box.size]).toEqual([3, undefined, 0]);
    await sender.stop();
  });

  it('L29 §6: one report that the server refuses holds back no other', async () => {
    const t = setup(['a', 'b', 'c'], (id) => ({ status: id === 'a' ? 400 : 200 }));
    const sender = t.start();
    await settle();
    await t.pass(60_000);
    expect(t.sent.map(({ id }) => id).slice(0, 3)).toEqual(['a', 'b', 'c']);
    expect([...t.box.keys()]).toEqual(['a']);
    await sender.stop();
  });

  it('L29 §5.9.2: waits as long as the server asks, up to a day', async () => {
    const t = setup(['a'], () => ({ status: 429, retryAfterMs: 7 * 86_400_000 }));
    const sender = t.start();
    await settle();
    await t.pass(86_400_000 - 1);
    expect(t.sent).toHaveLength(1);
    await t.pass(1);
    expect(t.sent).toHaveLength(2);
    await sender.stop();
  });

  it('L29 §5.9.2: a send that nobody answers ends after 30 seconds, and a stop ends it at once', async () => {
    const t = setup(['a'], () => 'waits');
    const sender = t.start();
    await settle();
    await t.pass(30_000);
    expect([t.signals[0]?.aborted, t.state.lastError]).toEqual([true, { status: null }]);
    await t.pass(60_000);
    expect(t.sent).toHaveLength(2);
    const before = structuredClone(t.state);
    await sender.stop();
    expect(t.signals[1]?.aborted).toBe(true);
    // A stop is no failure of the server.
    expect({ ...t.state, sends: [] }).toEqual({ ...before, sends: [] });
    await t.pass(7 * 86_400_000);
    expect(t.sent).toHaveLength(2);
  });
});
