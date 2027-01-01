import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { runBundle } from '@koda/contracts/link/bundle-fixture';
import type { RunBundleV1 } from '@koda/contracts/link/run-bundle';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { canonicalJson } from '../../kernel';
import { createInProcessClient } from '../testing';
import { POLL } from './m4-fixture';
import { twoCores } from './m10-two-cores-fixture';

/** What the Core of a host does with the bundle of a run (L24b §5.15), both Cores real. */

const pair = twoCores(() => startFakeProviderServer([...defaultRoutes]));
const KEY = 'sk-test-of-the-desktop';
const base = runBundle();
const connectionId = base.models[0]!.modelId.split(':')[0]!;
const runId = base.run.id;
const said = (text: string) => ({
  stream: [{ text }],
  finish: 'stop',
  usage: { input: 9, output: 3 },
});

async function linked() {
  const p: Awaited<ReturnType<typeof pair>> = await pair({
    host: () => ({ ports: { network: { testProviderBase: p.t.server.url } } }),
  });
  await p.trust();
  await p.reaches('linked');
  const session = p.cores().current(p.id)!;
  await session.ready;
  const { hostlink } = session.call;
  const db = p.host.core.db.conn;
  const there = createInProcessClient(p.host.core);
  return {
    ...{ p, hostlink, db },
    load: (turns: object[]) =>
      there.test.fakeModel.load({ connectionId, script: { turns } } as never),
    calls: async () =>
      (await there.test.fakeModel.calls({ connectionId } as never)).calls as unknown as {
        tools: { name: string }[];
      }[],
    run: (id: string = runId) =>
      db.prepare('select status, hold_reason, error_code from runs where id = ?').get(id),
    /** The clock of the host goes on while the test waits. */
    until: (ask: () => unknown) =>
      expect.poll(() => {
        p.host.clock.advance(10);
        return ask();
      }, POLL),
    lend: (id: string = runId) =>
      hostlink.runs.credentials({
        runId: id,
        credentials: base.credentialRefs.map((credential) => ({ ...credential, value: KEY })),
      } as never),
  };
}

const sha = (text: string) => createHash('sha256').update(text).digest('hex');

const bundle = (patch: Partial<RunBundleV1> = {}): RunBundleV1 => ({
  ...base,
  agent: { ...base.agent, instructions: 'Answer in one word.', userName: 'Ana' },
  memory: [
    {
      ...{ id: 'mem_01JF0000000000000000000000', kind: 'fact', scope: 'agent', tainted: false },
      ...{ title: 'The harbour', content: 'The harbour master is Ines.' },
    },
  ] as RunBundleV1['memory'],
  ...patch,
});

describe.skipIf(process.platform === 'win32')('a run of the desktop on its host', () => {
  it('works with the agent, the model and the memory of its bundle, once the key is there', async () => {
    const h = await linked();
    await h.load([said('Ahoy')]);
    const sent = bundle();
    const answer = await h.hostlink.runs.start({ bundle: sent });
    expect(answer).toEqual({
      hostSessionId: expect.stringMatching(/^ses_/) as string,
      accepted: true,
      bundleSha256: sha(canonicalJson(sent)),
    });
    // The key is lent apart from the bundle, and nothing of the run happens before (L24b §5.10).
    await h.until(() => h.run()).toMatchObject({ status: 'held', hold_reason: 'credentials' });
    await h.lend();
    await h.until(() => h.run()).toMatchObject({ status: 'completed', error_code: null });

    const page = await h.hostlink.sessions.events({
      hostSessionId: answer.hostSessionId,
      after: 0,
      limit: 500,
    });
    expect(page.events.map(({ type }) => type)).toContain('message.created');
    expect(page.events.map(({ seq }) => seq)).toEqual(page.events.map((_, i) => i + 1));
    expect(JSON.stringify(page.events)).toContain('Ahoy');
    expect(await h.hostlink.runs.after({ after: 0, limit: 500 })).toMatchObject({
      runs: [{ runId, rootRunId: runId, kind: 'root', state: 'completed' }],
    });

    const [call] = await h.calls();
    expect(call?.tools.map(({ name }) => name)).toEqual(sent.tools.names);
    const prompt = JSON.stringify(call);
    for (const part of ['Answer in one word.', 'The harbour master is Ines.', 'Ana'])
      expect(prompt).toContain(part);
    // Never on a disk of the host.
    expect(JSON.stringify(page)).not.toContain(KEY);
  });

  it('L24b AC 42: a start that is repeated answers for the first run', async () => {
    const h = await linked();
    await h.load([said('Ahoy')]);
    const first = await h.hostlink.runs.start({ bundle: bundle() });
    expect(await h.hostlink.runs.start({ bundle: bundle() })).toEqual(first);
    // Another bundle under the same name does not run. The desktop sees it by the digest.
    const place = { folder: '/elsewhere', project: '/elsewhere' };
    const checkout = { ...place, gitConfigHash: 'a'.repeat(64), coAuthor: false };
    const other = { ...bundle(), checkout };
    expect(await h.hostlink.runs.start({ bundle: other })).toEqual(first);
    await h.lend();
    await h.until(() => h.run()).toMatchObject({ status: 'completed' });
    expect(await h.hostlink.runs.start({ bundle: bundle() })).toEqual(first);
    expect(h.db.prepare('select count(*) from runs').pluck().get()).toBe(1);
    expect(await h.calls()).toHaveLength(1);
  });

  it('L24b AC 41: a run that was stopped before it came is refused', async () => {
    const h = await linked();
    const stop = { action: 'stop' as const, runId, controlId: 'a-stop-of-the-desktop' };
    expect(await h.hostlink.runs.control(stop)).toEqual({ ok: true, known: false });
    await expect(h.hostlink.runs.start({ bundle: bundle() })).rejects.toMatchObject({
      code: 'host.run_tombstoned',
    });
    expect(h.db.prepare('select count(*) from runs').pluck().get()).toBe(0);
    expect(h.db.prepare('select count(*) from conversations').pluck().get()).toBe(0);
  });

  it('L24b AC 98: a model that does not answer from here is left out, and without one nothing starts', async () => {
    const h = await linked();
    const [primary] = base.models as [RunBundleV1['models'][number]];
    // The server of the fixture is on the loopback of the desktop as far as a local model goes.
    const local = {
      ...primary,
      ...{ role: 'fallback', modelId: 'prv_01JF0000000000000000000001:qwen' },
      connection: { kind: 'local', brand: 'ollama', label: 'Mine', baseUrl: h.p.t.server.url },
      credentialRef: undefined,
    } as RunBundleV1['models'][number];
    delete (local as { credentialRef?: string }).credentialRef;
    await expect(
      h.hostlink.runs.start({ bundle: { ...bundle(), models: [{ ...local, role: 'primary' }] } }),
    ).rejects.toMatchObject({ code: 'host.provider_unreachable' });
    expect(h.db.prepare('select count(*) from runs').pluck().get()).toBe(0);

    await h.load([said('Ahoy')]);
    const { hostSessionId } = await h.hostlink.runs.start({
      bundle: { ...bundle(), models: [primary, local] },
    });
    await h.lend();
    await h.until(() => h.run()).toMatchObject({ status: 'completed' });
    const { events } = await h.hostlink.sessions.events({ hostSessionId, after: 0, limit: 500 });
    expect(events.filter(({ type }) => type === 'model.fallback_blocked')).toMatchObject([
      { payload: { to: local.modelId, reason: 'unreachable' } },
    ]);
  });

  it('decides with the rules of the newest bundle, and has the skills of it', async () => {
    const h = await linked();
    const calling = (name: string, args: object) => ({
      stream: [{ toolCall: { name, args } }],
      ...{ finish: 'tool-calls', usage: { input: 9, output: 3 } },
    });
    const text = '# Tides\n\nHigh tide comes twice a day.';
    const instructions = `blb_${sha(text)}`;
    const chunk = new TextEncoder().encode(text);
    await h.hostlink.blobs.put({ id: instructions, offset: 0, chunk, final: true });
    const skills = [
      {
        ...{ id: 'skl_01JF0000000000000000000000', name: 'tides', title: 'Tides', version: 3 },
        ...{ description: 'When the harbour is deep enough', tools: [], scope: 'library' },
        ...{ trusted: false, instructions, files: [] },
      },
    ] as unknown as RunBundleV1['skills'];
    const rules = [
      {
        ...{ id: 'rul_01JF0000000000000000000000', agentId: base.agent.id, automationId: null },
        ...{ effect: 'ask', matcher: { kind: 'tool' }, toolName: 'write_file' },
        ...{ appliesUnattended: false, status: 'active', source: 'settings', enabled: true },
        ...{ matchCount: 0, lastMatchedAt: null, createdAt: '2026-01-01T00:00:00.000Z' },
        preview: { key: 'guardrails.rule.tool' },
      },
    ] as unknown as RunBundleV1['guardrails']['rules'];
    const permissions = { ...base.guardrails.permissions, mode: 'auto-edit' as const };
    const next = (n: number, patch: Partial<RunBundleV1>): RunBundleV1 => ({
      ...bundle({
        agent: { ...base.agent, permissionMode: 'auto-edit' },
        tools: { ...base.tools, names: ['write_file', 'load_skill'] },
        ...patch,
      }),
      run: {
        ...base.run,
        id: `run_01JF000000000000000000000${n}`,
        input: { ...base.run.input, messageId: `msg_01JF000000000000000000000${n}` },
      },
    });

    const one = next(1, { guardrails: { ...base.guardrails, permissions, rules }, skills });
    await h.load([
      calling('load_skill', { name: 'tides' }),
      calling('write_file', { path: 'one.md', content: 'Tide at nine' }),
    ]);
    const { hostSessionId } = await h.hostlink.runs.start({ bundle: one });
    await h.lend(one.run.id);
    await h.until(() => h.run(one.run.id)).toMatchObject({ status: 'waiting_approval' });
    expect(JSON.stringify((await h.calls()).at(-1))).toContain('High tide comes twice a day.');
    const stop = { action: 'stop' as const, runId: one.run.id, controlId: 'the-stop-of-the-first' };
    expect(await h.hostlink.runs.control(stop)).toEqual({ ok: true, known: true });
    await h.until(() => h.run(one.run.id)).toMatchObject({ status: 'cancelled' });

    const two = next(2, {
      session: { ...base.session, hostSessionId, nextOrd: 9 },
      guardrails: { ...base.guardrails, permissions },
    });
    await h.load([calling('write_file', { path: 'two.md', content: 'Tide at ten' }), said('Done')]);
    await h.hostlink.runs.start({ bundle: two });
    await h.lend(two.run.id);
    await h.until(() => h.run(two.run.id)).toMatchObject({ status: 'completed' });
    const written = h.db.prepare('select status from tool_calls where run_id = ?').pluck();
    expect(written.all(two.run.id)).toEqual(['done']);
    // The skill went away with the bundle that had it.
    expect(JSON.stringify((await h.calls()).at(-1))).not.toContain('When the harbour');
  });
});
