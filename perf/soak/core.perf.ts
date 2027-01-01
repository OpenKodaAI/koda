import { EventEmitter } from 'node:events';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';
import { desktopFixture, turn } from '../../src/core/api/compose/m4-fixture';
import { localCheckout } from '../../src/core/api/compose/m6-checkout-fixture';
import { realClock } from '../../src/core/kernel';
import { createDesktopPtyBridge, PtyCommand } from '../../src/core/terminals';
import { defaultRoutes, startFakeProviderServer } from '../../test/fake-provider-http';
import { record } from '../../test/fixtures/perf-record';

/**
 * `W-soak` of L27 §5.1 for the Core: a day of work on the fake clock. Every ten minutes a routine
 * runs, about every half hour somebody sends a message whose answer uses a tool, the status is read
 * each minute and two terminals write. Between a quarter of the day and its end the heap may grow
 * by 20 MB (B27).
 */
const MINUTE = 60_000;
const STEPS = 144;
const CHATS = 50;
const ENDED = new Set(['completed', 'failed', 'cancelled']);

setFlagsFromString('--expose-gc');
const gc = runInNewContext('gc') as () => void;
/** What the heap holds when everything that nobody reaches is gone. */
async function heapMb(): Promise<number> {
  for (let n = 0; n < 3; n++) {
    gc();
    await new Promise((done) => setImmediate(done));
  }
  return process.memoryUsage().heapUsed / 1024 ** 2;
}

/** Two shells that write when the test says so. */
function shells() {
  const open = new Map<number, EventEmitter>();
  function port() {
    const events = new EventEmitter();
    return Object.assign(events, {
      close: () => void events.emit('close'),
      postMessage(message: unknown) {
        const cmd = PtyCommand.parse(message);
        const reply = (data: object) =>
          setImmediate(() => events.emit('message', { id: cmd.id, ...data }));
        if (cmd.op === 'spawn') {
          open.set(cmd.id, events);
          reply({ op: 'ready', pid: 4242 });
        }
        if (cmd.op === 'kill') reply({ op: 'exit', code: null });
        if (cmd.op === 'snapshot')
          reply({
            op: 'snapshot',
            ticket: cmd.ticket,
            value: { kind: 'snapshot', seq: 1, data: '' },
          });
      },
    });
  }
  return {
    bridge: () => createDesktopPtyBridge(realClock, port),
    write(text: string) {
      for (const [id, events] of open) events.emit('message', { id, op: 'output', data: text });
      return open.size;
    },
  };
}

it('L27 B27: a day of work leaves the heap of the Core as it was', async () => {
  const pty = shells();
  const server = await startFakeProviderServer([...defaultRoutes]);
  const t = await desktopFixture(
    async () => server,
    undefined,
    undefined,
    undefined,
    () => ({ outside: () => ({ pty: pty.bridge() }) }),
  )();
  const { worktreeId } = await localCheckout(t, 'sha1');
  for (let n = 0; n < 2; n++)
    await t.client.code.createTerminal({ cols: 80, rows: 24, worktreeId });

  const chats = [];
  for (let n = 0; n < 5; n++) chats.push(await t.chat(`Agent ${String(n)}`, 'auto-edit'));
  const { value: routine } = await t.client.automations.create({
    name: 'Rounds',
    agentId: chats[0]!.agent.id,
    prompt: 'Look around',
    trigger: { kind: 'schedule', cron: '*/10 * * * *', tz: 'UTC' },
    destination: { kind: 'none', label: '' },
  });
  const count = (sql: string, ...values: unknown[]) =>
    (t.db.prepare(sql).get(...values) as { n: number }).n;
  const routineRuns = () =>
    count(
      `select count(*) n from automation_runs
        where automation_id = ? and status in ('success', 'failed', 'skipped')`,
      routine.id,
    );
  /** Real time for the run, while the clock of the Core stands still. */
  async function until(check: () => boolean) {
    for (let n = 0; !check(); n++) {
      if (n > 5_000) throw new Error('the work of this step did not end');
      t.clock.advance(0);
      await new Promise((done) => setTimeout(done, 2));
    }
  }

  const heap: number[] = [];
  let sent = 0;
  t.clock.advance(10 * MINUTE - (t.clock.now() % (10 * MINUTE)) - 1);
  for (let step = 1; step <= STEPS; step++) {
    await t.load([turn([{ text: 'Nothing new.' }])]);
    for (let minute = 0; minute < 10; minute++) {
      t.clock.advance(MINUTE);
      await t.client.status.snapshot({});
    }
    await until(() => routineRuns() >= step);
    if (sent < Math.floor((step * CHATS) / STEPS)) {
      const chat = chats[sent % chats.length]!;
      sent += 1;
      await t.load([
        turn([{ toolCall: { name: 'list_dir', args: { path: '.' } } }]),
        turn([{ text: `The folder is as it was. ${'It has no new file. '.repeat(20)}` }]),
      ]);
      const { value } = await t.client.sessions.send({
        conversationId: chat.conversationId,
        text: `Look at the folder, please, for the ${String(sent)}th time.`,
        delivery: 'queue',
      });
      const of = 'select status from runs where conversation_id = ? order by rowid desc limit 1';
      await until(() =>
        ENDED.has((t.db.prepare(of).get(chat.conversationId) as { status?: string })?.status ?? ''),
      );
      expect(value).toBeDefined();
    }
    expect(pty.write(`${'a line of a program that runs all day '.repeat(25)}\r\n`)).toBe(2);
    // The fake vendor keeps what it was asked. That is not memory of the Core.
    server.requests.length = 0;
    if (step % (STEPS / 4) === 0) heap.push(await heapMb());
  }
  expect(sent).toBe(CHATS);
  expect(
    count("select count(*) n from automation_runs where status = 'success'"),
  ).toBeGreaterThanOrEqual(STEPS);
  const [quarter = 0] = heap;
  const end = heap.at(-1) ?? 0;
  record('B27.core', Math.max(0, end - quarter), 1, {
    ...{ quarter, half: heap[1] ?? 0, threeQuarters: heap[2] ?? 0, end },
  });
});
