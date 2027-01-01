import { describe, expect, it } from 'vitest';
import type { CrashSetting } from './crash';
import { crashSetting } from './crash/settings';
import { FakeMainClock } from './fake-core.test-support';
import { followSettings } from './follow-settings';

const settle = () => new Promise((resolve) => setImmediate(resolve));

type Client = Parameters<typeof followSettings>[0];

/** A Core with one setting, as main's own client sees it. */
function setup() {
  let head = 40;
  let on: unknown = false;
  let broken = false;
  let wake: () => void = () => undefined;
  const asked: number[] = [];
  const client = {
    settings: {
      all: () =>
        Promise.resolve({
          workspace: {
            'diagnostics.crashUpload.enabled': on,
            'diagnostics.crashUpload.endpoint': 'https://k@s.example/1',
          },
        }),
    },
    feed: {
      changes: async function* changes(
        { after }: { after: number },
        { signal }: { signal: AbortSignal },
      ) {
        asked.push(after);
        await Promise.resolve();
        if (broken) throw new Error('gone');
        if (after > head) {
          yield { type: 'resync', head };
          return;
        }
        while (!signal.aborted) {
          if (after < head) yield { type: 'items', items: [], cursor: (after = head) };
          else yield { type: 'heartbeat', at: '' };
          await new Promise<void>((resolve) => {
            wake = resolve;
            signal.addEventListener('abort', () => resolve(), { once: true });
          });
          if (broken) throw new Error('gone');
        }
      },
    },
  } as unknown as Client;
  const change = async (value: unknown) => {
    on = value;
    head += 1;
    wake();
    await settle();
  };
  const fail = async (state: boolean) => {
    broken = state;
    wake();
    await settle();
  };
  return { client, change, fail, asked };
}

describe('crash setting', () => {
  it('L29 AC 16: main hears the setting at the start and with each change', async () => {
    const t = setup();
    const clock = new FakeMainClock();
    const told: CrashSetting[] = [];
    const end = new AbortController();
    const done = followSettings(t.client, clock, end.signal, (workspace) => {
      const setting = crashSetting(workspace);
      if (setting) told.push(setting);
    });
    await settle();
    expect(told).toEqual([{ enabled: false, endpoint: 'https://k@s.example/1' }]);
    await t.change(true);
    await t.change(false);
    expect(told.map(({ enabled }) => enabled)).toEqual([false, true, false]);
    // A value of no known form says nothing, so nothing starts.
    await t.change('yes');
    expect(told).toHaveLength(3);
    expect(t.asked).toEqual([Number.MAX_SAFE_INTEGER, 40]);

    // The Core gives no answer for a while: it is asked again, and not in a circle.
    await t.fail(true);
    expect(t.asked).toHaveLength(2);
    await t.fail(false);
    await t.change(true);
    clock.advance(5_000);
    await settle();
    expect(t.asked).toHaveLength(3);
    expect(told.at(-1)?.enabled).toBe(true);
    end.abort();
    await done;
  });
});
