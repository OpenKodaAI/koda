import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { tableForm } from '../../../../test/fixtures/agent-validation-table';
import {
  chatCompletionCall,
  chatCompletionStream,
  defaultRoutes,
  startFakeProviderServer,
  type FakeReply,
  type FakeRoute,
} from '../../../../test/fake-provider-http';
import {
  hasHostBundle,
  publish,
  thisRelease,
  type Release,
} from '../../../../test/fixtures/host-bundle';
import { buildImage, startSshContainer, type SshContainer } from '../../../../test/ssh-container';
import { KodaError } from '../../kernel';
import { coreLinksOf } from '../compose';
import { desktopFixture } from './m4-fixture';
import { hostsOf } from './m10-hosts-fixture';
import { replaced } from './m10-mirror-fixture';

/**
 * Delegation from a run on a real host, behind OpenSSH and with the Core of a release (scenario S19
 * of L28 §5.5, L24b §5.32). The models are on this computer.
 */

const CHAT = '/v1/chat/completions';
const PATIENCE = { timeout: 60_000, interval: 50 };
const TASK = 'Look for the colour of the gate.';
const FOUND = 'It is green';

/** An answer that begins at once and ends when the test says so. */
function held(reply: FakeReply) {
  let go = () => {};
  const until = new Promise<void>((resolve) => (go = resolve));
  return { reply: { ...reply, pause: { chunks: 1, until } }, go: () => go() };
}
/** What the caller gets first, what the worker gets, how often each of them asked, and what the
 * caller sent with the result of its call. */
let caller = held(chatCompletionStream('llama'));
let worker = held(chatCompletionStream('llama'));
let asked = { caller: 0, worker: 0 };
let read: string[] = [];
const model: FakeRoute = ({ path, body }) => {
  // A title has no tools.
  if (path !== CHAT || !body.includes('"tools":[')) return undefined;
  if (body.includes('"role":"tool"')) {
    read.push(body);
    return chatCompletionStream('llama', 'Thanks');
  }
  const who = body.includes(TASK) ? 'worker' : 'caller';
  asked[who] += 1;
  return who === 'worker' ? worker.reply : caller.reply;
};
let release: Release;
const desktop = desktopFixture(
  () => startFakeProviderServer([model, ...defaultRoutes]),
  ...[undefined, undefined, undefined],
  () => ({
    config: () => ({ appVersion: release.version }),
    outside: () => ({ resourcesDir: release.resourcesDir }),
  }),
);

describe.runIf(hasHostBundle)('a worker of a run on a real host', { timeout: 180_000 }, () => {
  let container: SshContainer;
  beforeEach(async () => {
    container = await startSshContainer({ image: await buildImage('host') });
  }, 600_000);
  afterEach(() => container?.close());

  /** The run on the host has asked its model, which will want `args` of `delegate`. */
  async function open(args: (agentId: string) => object, isLost = false) {
    release = thisRelease();
    await publish(container, release);
    const t = await desktop();
    const { client, db } = t;
    const hosts = hostsOf(t, container.key);
    const id = await hosts.add('studio', { ...container.link, username: 'dev' });
    await client.hosts.update({ id, patch: { mode: 'remote-core' } });
    await hosts.trust(id, { hostKey: { fingerprint: container.hostFingerprint } });
    const until = <T>(ask: () => T) =>
      expect.poll(() => {
        t.clock.advance(50);
        return ask();
      }, PATIENCE);
    const { agent } = await t.chat('Local');
    const { providerId, modelId } = t.model;
    const form = tableForm(providerId, { modelId, name: 'Sol' });
    const other = (await client.agents.create({ form })).value.id;
    const { value: talk } = await client.conversations.create({
      ...{ kind: 'session', title: 'There', agentIds: [agent.id], hostId: id },
    });
    db.prepare(
      `insert into conversation_members (conversation_id, agent_id, role, joined_at, joined_via,
         joined_by, position) values (?, ?, 'member', 0, 'added', 'system', 1)`,
    ).run(talk.id, other);

    asked = { caller: 0, worker: 0 };
    read = [];
    worker = held(chatCompletionStream('llama', FOUND));
    caller = held(chatCompletionCall('llama', 'delegate', { instruction: TASK, ...args(other) }));
    const how = { uploadIds: [], delivery: 'queue' as const };
    const sent = await client.sessions.send({ conversationId: talk.id, text: 'Go', ...how });
    const runId = sent.value.runId!;
    await until(() => asked.caller).toBe(1);

    const links = () => coreLinksOf(t.core);
    // What this computer tells the host about a worker never gets there.
    if (isLost)
      replaced({ p: { id, cores: links } } as never, 'workers', 'result', () => {
        throw new KodaError('host.offline');
      });
    const row = (sql: string, ...values: string[]) =>
      db.prepare(sql).get(...values) as Record<string, unknown> | undefined;
    return {
      ...{ t, runId, other, until },
      run: () => row('select status, host_id from runs where id = ?', runId),
      worker: () => row('select * from workers where parent_run_id = ?', runId),
      owed: () => row('select state from host_delegations'),
      link: () => links().status(id).state,
      connect: () => client.hosts.connect({ id }),
      /** The connection ends, and the Core of the host goes on. */
      cut: async () => {
        await container.run(['sh', '-c', "pkill -f '^sshd: dev' || pkill -f 'sshd.*dev'"]);
        // The clock of this computer stands still, so nothing connects again.
        await expect.poll(() => links().status(id).state, PATIENCE).not.toBe('linked');
      },
    };
  }

  it('S19a: works on the host for another agent, and its caller needs nothing of this computer', async () => {
    const h = await open((agentId) => ({ agent_id: agentId, wait: true }), true);
    caller.go();
    await h.until(() => asked.worker).toBe(1);
    worker.go();
    await h.until(h.run).toMatchObject({ status: 'completed' });
    expect(h.worker()).toMatchObject({
      ...{ agent_id: h.other, root_run_id: h.runId, state: 'finished', summary: FOUND },
    });
    const { run_id: workerRun } = h.worker()!;
    expect(
      h.t.db.prepare('select kind, state from host_runs where run_id = ?').get(workerRun),
    ).toMatchObject({ state: 'ended' });
    expect(read).toHaveLength(1);
    expect(read[0]!.split(FOUND)).toHaveLength(2);
  });

  it('S19b: works here, and its result crosses a link that broke once', async () => {
    const h = await open(() => ({ on: 'desktop', wait: true }));
    caller.go();
    await h.until(() => asked.worker).toBe(1);
    await h.until(() => h.worker()?.['state']).toBe('running');
    await h.cut();
    worker.go();
    await expect.poll(h.owed, PATIENCE).toEqual({ state: 'result_owed' });
    expect(h.run()).toMatchObject({ status: 'running' });
    await h.until(h.link).toBe('linked');
    await h.until(h.run).toMatchObject({ status: 'completed' });
    await h.until(h.owed).toEqual({ state: 'delivered' });
    expect(read).toHaveLength(1);
    expect(read[0]!.split(FOUND)).toHaveLength(2);

    // As if the answer of the host had been lost: it hears of it again, and nothing comes of it.
    await h.cut();
    h.t.db.exec(`update host_delegations set state = 'result_owed', delivered_at = null`);
    // No work is left there that would bring the link back.
    void h.connect();
    await h.until(h.link).toBe('linked');
    await h.until(h.owed).toEqual({ state: 'delivered' });
    expect(read).toHaveLength(1);
    expect(asked).toEqual({ caller: 1, worker: 1 });
    expect(h.run()).toMatchObject({ status: 'completed' });
  });
});
