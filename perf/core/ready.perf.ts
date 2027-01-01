import { fork } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import * as z from 'zod';
import { bridgeKeyWrapper } from '../../src/core/api';
import { createInProcessClient, fakeHostBridge, openTestCore } from '../../src/core/api/testing';
import { percentile, record } from '../../test/fixtures/perf-record';
import { LARGE, seededCopy, seedTime } from '../seed';

const ENTRY = resolve(import.meta.dirname, '../../out/main/core.js');
const HOST = resolve(import.meta.dirname, 'ready-host.mjs');
const UNWRAP_MS = 2_000;
const RUNS = 20;

const Message = z.looseObject({
  type: z.string(),
  id: z.number().optional(),
  method: z.string().optional(),
  params: z.record(z.string(), z.unknown()).optional(),
  bootMs: z.number().optional(),
});

/** A keychain that answers with what it got: the test is about the time, not about the lock. */
const answers = {
  'vault.backend': () => ({ backend: 'keychain', asyncAvailable: true }),
  'vault.wrap': ({ key }: { key: string }) => ({ wrapped: key }),
  'vault.unwrap': ({ wrapped }: { wrapped: string }) => ({ key: wrapped }),
  'vault.anchorRead': () => ({ unsupported: true }),
};

let dir: string;
let cleanup: () => void;
beforeAll(async () => {
  if (!existsSync(ENTRY)) throw new Error('build first: `pnpm perf` does it');
  ({ dir, cleanup } = await seededCopy(LARGE));
  const bridge = fakeHostBridge(answers as never);
  const ports = { hostBridge: bridge, keyWrapper: bridgeKeyWrapper(bridge) };
  const t = openTestCore({}, dir, { clockStart: seedTime(Date.now()), ports });
  await createInProcessClient(t.core, 'local-desktop').vault.setup({ method: 'safe-storage' });
  t.close();
});
afterAll(() => cleanup());

/** One start. `unlocked` tells whether the slow keychain had answered when the Core was ready. */
async function start() {
  const started = performance.now();
  const child = fork(
    HOST,
    [ENTRY, '--flavour', 'desktop', '--data-dir', dir, '--core-epoch', '1'],
    {
      env: { ...process.env, KODA_DATA_DIR: dir },
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    },
  );
  let unlocked = false;
  const reply = async (id: number, method: string, params: never) => {
    if (method === 'vault.unwrap') {
      await wait(UNWRAP_MS);
      unlocked = true;
    }
    const answer = answers[method as keyof typeof answers] as
      ((params: never) => object) | undefined;
    if (child.connected && answer)
      child.send({ type: 'reply', id, ok: true, result: answer(params) });
  };
  try {
    return await new Promise<{ ms: number; bootMs: number; unlocked: boolean }>((done, fail) => {
      child.on('message', (raw) => {
        const { type, id, method, params, bootMs } = Message.parse(raw);
        if (type === 'fatal') fail(new Error(JSON.stringify(raw)));
        if (type === 'call' && id !== undefined && method) void reply(id, method, params as never);
        if (type === 'ready')
          done({ ms: performance.now() - started, bootMs: bootMs ?? 0, unlocked });
      });
      child.on('exit', (code) => fail(new Error(`the Core ended with ${String(code)}`)));
    });
  } finally {
    child.removeAllListeners('exit');
    const gone = new Promise((done) => child.once('exit', done));
    child.send({ type: 'prepareShutdown', reason: 'quit', deadlineMs: 5_000 });
    await gone;
  }
}

it('L01 AC 19: the Core is ready while the keychain still thinks, B3', async () => {
  const runs = [];
  for (let n = 0; n <= RUNS; n++) runs.push(await start());
  const [cold, ...warm] = runs;
  const times = warm.map(({ ms }) => ms);
  record('B3.ready', percentile(times, 0.95), times.length, {
    first: cold?.ms ?? 0,
    median: percentile(times, 0.5),
    'boot only, median': percentile(
      warm.map(({ bootMs }) => bootMs),
      0.5,
    ),
  });
  // The order is the promise. The time is reported and fails nothing (L27 §5.4).
  expect(runs.filter(({ unlocked }) => unlocked)).toEqual([]);
});
