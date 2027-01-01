import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { hasHostHelpers, resourcesWithHelpers } from '../../../../test/fixtures/host-helpers';
import { askHook, intrude, knock } from '../../../../test/fixtures/koda-hook-client';
import { withHostAgent } from './m10-host-agent-fixture';
import {
  alive,
  answer,
  cliAgent,
  cliLog,
  during,
  hook,
  onlyFakes,
  runs,
  started,
  steps,
  turn,
} from './m10-host-cli-fixture';
import { POLL } from './m4-fixture';

/** What ends the CLI of an SSH host, and how its run goes on (L05 §4.3, §5.9.3, §5.14.2). */

type Options = NonNullable<Parameters<ReturnType<typeof withHostAgent>>[0]>;
type There = Awaited<ReturnType<typeof bare>>;
const agentWithHost = withHostAgent(
  () => startFakeProviderServer([...defaultRoutes]),
  undefined,
  (home) => ({ discovery: 'path', env: { HOME: home, PATH: home } }),
);
const bare = (options: Options = {}) => agentWithHost({ before: onlyFakes, ...options });
const there = (options: Options = {}) =>
  bare({ resourcesDir: resourcesWithHelpers('linux-x64'), ...options });

const starts = (s: There) => cliLog(s.home).filter(({ start }) => start);
const turns = (s: There) => cliLog(s.home).filter((entry) => entry.turn);
const poll = (s: There, look: () => unknown) =>
  expect.poll(() => {
    s.t.clock.advance(50);
    return look();
  }, POLL);
/** The host takes connections again, and the wait of the next attempt goes by. */
async function back(s: There, runId: string, wanted: object) {
  s.fake.link.restore();
  await expect
    .poll(async () => {
      if ((await s.hosts.state(s.id)) === 'backoff') s.t.clock.advance(5_000);
      s.t.clock.advance(50);
      return s.run(runId);
    }, POLL)
    .toMatchObject(wanted);
}

it.skipIf(!hasHostHelpers)(
  'L05 §4.3: a turn that a cut ends waits for its host and goes on in the same thread',
  async () => {
    const s = await there();
    const { session } = await cliAgent(s, 'claude-cli');
    const text = steps({ sleep: 1_500 });
    const runId = await turn(s, await session(), text);
    await poll(s, () => turns(s).length).toBe(1);
    const [first] = starts(s);
    if (!first) throw new Error('nothing started');
    s.fake.link.cut({ refuse: true });
    await runs(s, runId, { status: 'held', hold_reason: 'offline' });
    await expect.poll(() => alive(first.pid), POLL).toBe(false);
    await back(s, runId, { status: 'completed' });
    expect(answer(s, runId)).toEqual([]);
    const [, second] = starts(s);
    expect(second?.start).toContain('--resume');
    expect(second?.session).toBe(first.session);
    expect(second?.pid).not.toBe(first.pid);
  },
  60_000,
);

it.skipIf(!hasHostHelpers)(
  'L05 §4.3: a cut while a person decides ends the question, and the next turn asks again',
  async () => {
    const s = await there();
    const { session } = await cliAgent(s, 'codex');
    const use = { use: 'commandExecution', with: { command: 'touch x', cwd: s.home } };
    const runId = await turn(s, await session(), steps(use));
    const pending = async () =>
      (await s.t.client.approvals.list({ state: 'pending' })).items.filter(
        (a) => a.runId === runId,
      );
    await runs(s, runId, { status: 'waiting_approval' });
    const [asked] = await pending();
    s.fake.link.cut({ refuse: true });
    await runs(s, runId, { status: 'held', hold_reason: 'offline' });
    expect(await pending()).toEqual([]);
    await back(s, runId, { status: 'waiting_approval' });
    const [again] = await pending();
    if (!again) throw new Error('nothing was asked');
    expect(again.id).not.toBe(asked?.id);
    await s.t.client.approvals.answer({ approvalId: again.id, answer: 'allow-once' });
    await runs(s, runId, { status: 'completed' });
    expect(answer(s, runId)).toEqual(['accept']);
  },
  60_000,
);

it.skipIf(process.platform === 'win32')(
  'L05 AC 37: the kill switch ends a CLI under the shell of its host',
  async () => {
    const s = await bare();
    const { session } = await cliAgent(s, 'claude-cli', 'plan');
    const runId = await turn(s, await session(), steps({ sleep: 600_000 }));
    await poll(s, () => turns(s).length).toBe(1);
    const { pid } = started(s.home);
    await s.t.client.guardrails.engageKillSwitch({});
    await poll(s, () => {
      s.t.clock.advance(1_000);
      return alive(pid);
    }).toBe(false);
    expect(s.run(runId)).not.toMatchObject({ status: 'running' });
  },
  60_000,
);

it.skipIf(process.platform === 'win32')(
  'L05 AC 37: a budget that a turn crosses ends the CLI, and its run waits for a decision',
  async () => {
    const s = await bare();
    const { session } = await cliAgent(s, 'claude-cli', 'plan');
    const runId = await turn(s, await session(), 'COST 5');
    await runs(s, runId, { status: 'waiting_approval' });
    await poll(s, () => alive(started(s.home).pid)).toBe(false);
  },
  60_000,
);

it.skipIf(!hasHostHelpers)(
  'L05 AC 22: bad calls change nothing, and the key of another process ends the session',
  async () => {
    const s = await there({ ssh: { forwarding: { streamLocal: false } } });
    const { session } = await cliAgent(s, 'claude-cli');
    const [one, two] = [await session(), await session()];
    for (const conversation of [one, two])
      await runs(s, await turn(s, conversation, 'Hello'), { status: 'completed' });
    const [first, second] = starts(s);
    if (!first || !second) throw new Error('two processes');
    const target = hook(second).args;
    const port = Number(target[2]);
    const rejected = () =>
      s.t.db.prepare("select payload from events where name = 'runtime.bridge_rejected'").all();
    const bad = await Promise.all(
      Array.from({ length: 100 }, () =>
        during(s, knock(port, 'POST /mcp HTTP/1.1\r\nHost: x\r\nContent-Length: 2\r\n\r\n{}')),
      ),
    );
    // One that had to give way to a newer one hears nothing.
    for (const said of bad) expect(said).toMatch(/^$|^HTTP\/1\.1 401/);
    expect(bad.filter(Boolean).length).toBeGreaterThan(0);
    expect(rejected()).toHaveLength(1);
    const after = await turn(s, two, steps({ tools: 1 }));
    await runs(s, after, { status: 'completed' });
    expect(answer(s, after)[0]).toContain('approve');

    // The helper itself stops at the wrong server, and nobody ends for that.
    const file = (entry: typeof first) => hook(entry).args.at(-1) ?? '';
    const wrong = [...target.slice(0, -1), file(first)];
    await during(s, askHook(hook(second).command, wrong, { jsonrpc: '2.0', id: 1, method: 'x' }));
    expect(alive(second.pid)).toBe(true);
    await during(s, intrude(port, file(first), file(second)));
    await poll(s, () => alive(second.pid)).toBe(false);
    expect(alive(first.pid)).toBe(true);
    expect(
      s.t.db.prepare('select state from runtime_sessions order by created_at').pluck().all(),
    ).toEqual(['live', 'lost']);
  },
  60_000,
);
