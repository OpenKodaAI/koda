import { readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { RunBundleV1 } from '@koda/contracts/link/run-bundle';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { hasHostHelpers } from '../../../../test/fixtures/host-helpers';
import { program } from '../../../../test/helpers/program';
import { give, optIn } from './m10-autonomy-fixture';
import {
  answer,
  answers,
  cliAgent,
  cliLog,
  during,
  onlyFakes,
  steps,
} from './m10-host-cli-fixture';
import { mirrorPair, replaced } from './m10-mirror-fixture';

/** A CLI that the person signed in on a host, for the runs of the Core there (L05 §5.14.3). */

const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));
type Pair = Awaited<ReturnType<typeof pair>>;

const withClis = () =>
  pair({
    before: onlyFakes,
    runtimeHost: (home) => ({ discovery: 'path', env: { HOME: home, PATH: home } }),
    host: (_version, home) => ({
      ports: {
        runtimeHost: {
          discovery: 'path',
          env: { HOME: home, PATH: `${join(home, 'bin')}:/usr/bin:/bin` },
          helper: () => ({ command: program('koda-hook'), args: [] }),
        },
      },
    }),
  });

/** The rig of the runs over SSH, for the host of a pair. The clocks of both go on together. */
function there(h: Pair) {
  const advance = (ms: number) => {
    h.t.clock.advance(ms);
    h.p.host.clock.advance(ms);
  };
  const t = Object.create(h.t, { clock: { value: { advance } } }) as typeof h.t;
  return { t, id: h.p.id, home: h.p.home } as unknown as Parameters<typeof cliAgent>[0];
}

/** The bundles that the host got, in their order. */
function bundlesOf(h: Pair): RunBundleV1[] {
  const seen: RunBundleV1[] = [];
  replaced(h, 'runs', 'start', (honest, input) => {
    seen.push((input as { bundle: RunBundleV1 }).bundle);
    return honest(input);
  });
  return seen;
}

/** A file whose time of the last look tells whether any program read it since. */
function watchedFile(path: string) {
  writeFileSync(path, '{"token":"of the user of the host"}');
  const old = new Date('2020-01-01T00:00:00Z');
  utimesSync(path, old, new Date('2020-01-02T00:00:00Z'));
  return () => statSync(path).atimeMs !== old.getTime();
}

describe.skipIf(!hasHostHelpers)('a CLI of a host with a Core', { timeout: 60_000 }, () => {
  it('L24b AC 53: runs under the Core of the host, and asks on the desktop', async () => {
    const h = await withClis();
    const s = there(h);
    const { agentId } = await cliAgent(s, 'claude-cli');
    const login = join(h.p.home, '.claude', '.credentials.json');
    const wasRead = watchedFile(login);
    const bundles = bundlesOf(h);
    const conversationId = await h.talk('With a CLI', agentId);
    const use = { use: 'Bash', with: { command: 'touch by-hand' } };
    const { runId = '' } = await h.send(conversationId, steps({ tools: 1 }, use, use));
    await answers(s, runId, 'allow-once');
    await answers(s, runId, 'deny');
    await h.until(() => h.run(runId)).toMatchObject({ status: 'completed' });
    const [tools, first, second] = answer(s, runId);
    expect(tools).toContain('approve');
    expect([first, second]).toEqual(['allow', 'deny']);
    expect(bundles).toHaveLength(1);
    expect(cliLog(h.p.home).filter(({ start }) => start)).toHaveLength(1);
    // Neither Core opened what the CLI keeps for itself. The look at the end shows that it would tell.
    expect(wasRead()).toBe(false);
    readFileSync(login);
    expect(wasRead()).toBe(true);
  });

  const modesHere = (h: Pair) =>
    h.t.db.prepare('select permission_mode from runs order by rowid').pluck().all();
  const marked = async (h: Pair, id: string) =>
    [...((await h.t.client.conversations.get({ id })).conversation.notEnforced ?? [])].sort();

  /** What the person reads and accepts before full access, for one of the computers. */
  async function accept(h: Pair, agentId: string, hostId?: string) {
    const { guardrails, runtimes } = h.t.client;
    const target = { agentId: agentId as `agt_${string}`, ...(hostId ? { hostId } : {}) };
    const { fullAccess } = await guardrails.enforcement(target as never);
    const rows = fullAccess.unenforced.map(({ guardrail: key, level: letter }) => ({
      ...{ key, letter },
    }));
    return runtimes.acknowledgeFullAccess({ target, rows, ackVersion: 1 } as never);
  }
  const cappedIn = (h: Pair, conversationId: string) =>
    h
      .logs(conversationId)
      .here.filter(({ type }) => type === 'runtime.full_access_capped')
      .map(({ payload }) => JSON.parse(payload) as Record<string, unknown>);
  it('L05 AC 30: full access goes only with the consent for that host', async () => {
    const h = await withClis();
    const s = there(h);
    const { agentId } = await cliAgent(s, 'claude-cli', 'full-access');
    const bundles = bundlesOf(h);
    await h.ask(await h.talk('Without the consent', agentId), 'Hello');
    // The run is lowered here already, with everything that it has of tools and rules.
    expect(bundles[0]?.agent.permissionMode).toBe('auto-edit');
    expect(bundles[0]?.logins).toMatchObject([{ permissionMode: 'auto-edit' }]);
    expect(JSON.stringify(bundles[0]?.logins)).not.toContain('ackRows');
    expect(bundles[0]?.credentialRefs).toEqual([]);

    await accept(h, agentId, h.p.id);
    const conversationId = await h.talk('With the consent', agentId);
    await h.ask(conversationId, 'Hello');
    const [login] = bundles[1]?.logins ?? [];
    expect(login).toMatchObject({ permissionMode: 'full-access', ackVersion: 1 });
    expect(login?.ackRows?.length).toBeGreaterThan(0);
    const modes = h.host.prepare('select permission_mode from runs order by rowid').pluck();
    expect(modes.all()).toEqual(['auto-edit', 'full-access']);
    expect(modesHere(h)).toEqual(['auto-edit', 'full-access']);
    expect(cappedIn(h, conversationId)).toEqual([]);
    // The sidebar and the header of the copy say what nobody enforces there (L05 §5.15 rule 3).
    expect(await marked(h, conversationId)).toEqual(login?.ackRows?.map(({ key }) => key).sort());
    await h.t.client.runtimes.revokeFullAccess({ runtime: 'claude-cli', hostId: h.p.id as never });
    expect(await marked(h, conversationId)).toEqual([]);
  });

  it('L05 AC 30: an automation goes there without full access, also with the consent', async () => {
    const h = await withClis();
    const { agentId } = await cliAgent(there(h), 'claude-cli', 'full-access');
    await optIn(h);
    const modes: string[] = [];
    replaced(h, 'automations', 'putTemplate', (honest, input) => {
      type Sent = { content: { template: Pick<RunBundleV1, 'agent' | 'logins'> } };
      const { template } = (input as Sent).content;
      modes.push(template.agent.permissionMode);
      expect(template.logins[0]?.permissionMode).toBe(template.agent.permissionMode);
      return honest(input);
    });
    await give(h, { agentId: agentId as `agt_${string}` });
    expect(modes).toEqual(['auto-edit']);
    await accept(h, agentId, h.p.id);
    // Nobody watches it. The consent changes nothing of what goes there (L05 §4.4).
    await give(h, { name: 'Second', agentId: agentId as `agt_${string}` });
    expect(new Set(modes)).toEqual(new Set(['auto-edit']));
    expect(modes.length).toBeGreaterThan(1);
  });

  it('L05 AC 30: a host that guarantees less than the person accepted lowers the mode', async () => {
    const h = await withClis();
    const s = there(h);
    const { agentId } = await cliAgent(s, 'claude-cli', 'full-access', undefined, true);
    await accept(h, agentId, h.p.id);
    // The desktop knows this program from before. The next Core of the host asks it again.
    const file = join(h.p.home, 'cli.mjs');
    writeFileSync(
      file,
      readFileSync(file, 'utf8').replace('--permission-prompt-tool auth', 'auth'),
    );
    h.p.kill();
    await h.until(() => h.p.link().state).not.toBe('linked');
    await h.back();
    const bundles = bundlesOf(h);
    const conversationId = await h.talk('Lowered', agentId);
    await h.ask(conversationId, 'Hello');
    expect(bundles[0]?.logins).toMatchObject([{ permissionMode: 'full-access' }]);
    const accepted = bundles[0]?.logins[0]?.ackRows?.map(({ key }) => key) ?? [];
    expect(accepted).not.toContain('approval');
    const { runtime, targetKey, unenforced } = cappedIn(h, conversationId)[0] ?? {};
    expect({ runtime, targetKey }).toEqual({ runtime: 'claude-cli', targetKey: 'local' });
    expect(unenforced).toContain('approval');
    expect(h.host.prepare('select permission_mode from runs').pluck().all()).toEqual(['plan']);
    expect(modesHere(h)).toEqual(['plan']);
    expect(await marked(h, conversationId)).toEqual([]);
    await h.ask(conversationId, 'Again');
    expect(cappedIn(h, conversationId)).toHaveLength(2);
    const said = h.t.db
      .prepare("select notice from messages where notice like '%full_access_capped%'")
      .pluck();
    expect(said.all()).toHaveLength(1);
  });

  it('R5106: the work of an automation uses the login of its host, with nobody to wait for one', async () => {
    const h = await withClis();
    const { agentId } = await cliAgent(there(h), 'claude-cli');
    const { automations } = h.t.client;
    const { value } = await automations.create({
      name: 'Digest',
      agentId: agentId as `agt_${string}`,
      prompt: 'Write the digest of today.',
      trigger: { kind: 'schedule', cron: '0 * * * *', tz: 'UTC' },
      hostId: h.p.id as `hst_${string}`,
    });
    await automations.runNow({ id: value.id });
    const last = h.t.db.prepare('select status, error from automation_runs order by rowid desc');
    await h.until(() => last.get()).toMatchObject({ status: 'success' });
    expect(cliLog(h.p.home).filter(({ turn }) => turn)).toHaveLength(1);
  });

  it('R5105: full access that is taken back ends the turn that uses it there', async () => {
    const h = await withClis();
    const s = there(h);
    const { agentId } = await cliAgent(s, 'claude-cli', 'full-access');
    await accept(h, agentId, h.p.id);
    const { runId = '' } = await h.send(await h.talk('Long', agentId), steps({ sleep: 60_000 }));
    await h.until(() => cliLog(h.p.home).some(({ turn }) => turn)).toBe(true);
    await h.t.client.runtimes.revokeFullAccess({ runtime: 'claude-cli', hostId: h.p.id as never });
    await h.until(() => h.run(runId)).toMatchObject({ status: 'cancelled' });
    expect(h.hostRunsOf(runId)).toMatchObject([{ status: 'cancelled' }]);
  });

  it('L05 §5.14.3: a run that waits for a sign-in on the host goes on after it', async () => {
    const h = await withClis();
    const s = there(h);
    const { agentId, credentialId } = await cliAgent(s, 'claude-cli');
    const login = join(h.p.home, '.claude', 'signed-in');
    const conversationId = await h.talk('Signed out', agentId);
    const known = () => h.host.prepare('select status from provider_credentials').pluck().get();
    /** The next pass of the engine there, once it knows of the sign-in. */
    const goesOn = async (runId: string) => {
      await h.until(known).toBe('ok');
      h.p.host.clock.advance(5_000);
      await h.until(() => h.run(runId)).toMatchObject({ status: 'completed', error_code: null });
    };
    const waiting = async () => {
      rmSync(login);
      const { runId = '' } = await h.send(conversationId, 'Hello');
      await h
        .until(() => h.run(runId))
        .toMatchObject({ status: 'held', error_code: 'provider.cli_signed_out' });
      return runId;
    };
    const first = await waiting();
    writeFileSync(login, '');
    await during(s, h.t.client.providers.test({ credentialId }));
    await goesOn(first);

    // The person can sign in with a terminal of their own while Koda does not see the host.
    h.p.kill();
    await h.until(() => h.p.link().state).not.toBe('linked');
    await h.back();
    const second = await waiting();
    await h.away();
    writeFileSync(login, '');
    await h.back();
    await goesOn(second);
  });

  it('L05 §5.14: a conversation of a host goes on when its model moves to a CLI and back', async () => {
    const h = await withClis();
    const { agentId } = await cliAgent(there(h), 'claude-cli');
    const agent = await h.t.client.agents.get({ id: agentId as `agt_${string}` });
    const conversationId = await h.talk('Moves');
    const uses = (modelId: string, providerConnectionId: string) =>
      h.t.client.conversations.switchModel({
        id: conversationId,
        modelId,
        providerConnectionId: providerConnectionId as `prv_${string}`,
      });
    const mirrors = () =>
      h.t.db
        .prepare('select mirror_of, sync_state from sessions where conversation_id = ?')
        .all(conversationId);
    await h.ask(conversationId, 'The word is marmalade.');
    const before = mirrors();
    await uses(String(agent.modelId), String(agent.providerId));
    await h.ask(conversationId, 'Say it.');
    const told = cliLog(h.p.home).flatMap(({ turn }) => turn ?? []);
    expect(told).toHaveLength(1);
    expect(told[0]).toContain('The word is marmalade.');
    await uses(h.modelId, h.connectionId);
    await h.ask(conversationId, 'Say it again.');
    await uses(String(agent.modelId), String(agent.providerId));
    await h.ask(conversationId, 'And once more.');
    // The desktop follows one log: the program changes, not the session.
    expect(mirrors()).toEqual(before);
    expect(cliLog(h.p.home).filter(({ start }) => start)).toHaveLength(2);
  });
});
