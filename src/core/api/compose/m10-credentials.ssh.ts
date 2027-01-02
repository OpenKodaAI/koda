import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import { RunBundleV1Schema } from '@koda/contracts/link/run-bundle';
import { assertCanaryFreeSync, makeCanary } from '../../../../test/canaries';
import { tableForm } from '../../../../test/fixtures/agent-validation-table';
import {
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
import { placesOf } from '../../../../test/fixtures/m10-canary-scan';
import { hostServer } from '../../../../test/fixtures/m10-host-mcp';
import { buildImage, startSshContainer, type SshContainer } from '../../../../test/ssh-container';
import { tempDir } from '../../kernel/testing';
import { coreLinksOf } from '../compose';
import { keyForm } from '../../../../test/contract/key-form';
import { desktopFixture } from './m4-fixture';
import { tokenAccount } from './m5-grants-fixture';
import { hostsOf } from './m10-hosts-fixture';
import { lie } from './m10-mirror-fixture';
import { person } from './m10-mirror-mcp-fixture';

/**
 * What the credentials of a run leave on a real host: OpenSSH in a container without a network, and
 * the Core of a release (L24b §5.10). The models are on this computer.
 */

const HOME = '/home/dev';
const NODE = `${HOME}/fixture-node`;
const PROGRAM = process.env['KODA_HOST_NODE'] ?? process.execPath;
const CHAT = '/v1/chat/completions';
const PATIENCE = { timeout: 60_000, interval: 50 };

/** What the model says to the runs, and how often they asked. */
let replies: FakeReply[] = [];
let worked = 0;
let release: Release;
const desktop = desktopFixture(
  async () => {
    replies = [];
    worked = 0;
    // Only the calls of the run have tools. A title has none.
    const run: FakeRoute = ({ path, body }) => {
      if (path !== CHAT || !body.includes('"tools":[')) return undefined;
      worked += 1;
      return replies.shift();
    };
    return startFakeProviderServer([run, ...defaultRoutes]);
  },
  ...[undefined, undefined, undefined],
  () => ({
    config: () => ({ appVersion: release.version }),
    outside: () => ({ resourcesDir: release.resourcesDir }),
    connections: {
      transport: {
        checkOAuth: () => Promise.reject(new Error('no sign-in in this test')),
        // The vendors of the accounts. Only this computer reaches them.
        send: () => {
          const user = { id: 1, login: 'tester', username: 'tester', name: 'Tester' };
          return Promise.resolve(Response.json({ ...user, user: { ...user, id: 'one' } }));
        },
      },
    },
  }),
);

/** The model wants this tool. */
function uses(name: string) {
  const base = { id: 'chatcmpl-fake', object: 'chat.completion.chunk', created: 0, model: 'llama' };
  const line = (choice: object) =>
    `data: ${JSON.stringify({ ...base, choices: [{ index: 0, ...choice }] })}\n\n`;
  const call = { index: 0, id: 'call_1', type: 'function', function: { name, arguments: '{}' } };
  return {
    ...chatCompletionStream('llama'),
    chunks: [
      line({ delta: { role: 'assistant', content: 'I look. ' } }),
      line({ delta: { tool_calls: [call] } }),
      line({ delta: {}, finish_reason: 'tool_calls' }),
      'data: [DONE]\n\n',
    ],
  };
}
function held(reply: ReturnType<typeof uses> | ReturnType<typeof chatCompletionStream>) {
  let go = () => {};
  const until = new Promise<void>((resolve) => (go = resolve));
  return { reply: { ...reply, pause: { chunks: 1, until } }, go: () => go() };
}

describe.runIf(hasHostBundle)('credentials on a real host', { timeout: 180_000 }, () => {
  let container: SshContainer;
  beforeEach(async () => {
    container = await startSshContainer({ image: await buildImage('host'), sandbox: true });
    await container.put('dev', NODE, readFileSync(PROGRAM), '755');
  }, 600_000);
  afterEach(() => container?.close());

  async function open() {
    release = thisRelease();
    await publish(container, release);
    const t = await desktop();
    const { client } = t;
    const hosts = hostsOf(t, container.key);
    const id = await hosts.add('studio', { ...container.link, username: 'dev' });
    await client.hosts.update({ id, patch: { mode: 'remote-core' } });
    await hosts.trust(id, { hostKey: { fingerprint: container.hostFingerprint } });
    const until = <T>(ask: () => T) =>
      expect.poll(() => {
        t.clock.advance(50);
        return ask();
      }, PATIENCE);

    /** A program of the host that a person approved. It says its key where a bad log would keep it. */
    const { path, cleanup } = tempDir('koda-server-');
    onTestFinished(cleanup);
    const text = readFileSync(hostServer(path), 'utf8').replace(
      "createHash('sha256').update(process.env.SERVER_KEY??'').digest('hex')",
      "(process.env.SERVER_KEY??'').length",
    );
    await container.put('dev', `${HOME}/server.mjs`, text);
    const { form, approve } = person({ t, until });
    const key = makeCanary();
    const { tool } = await approve({
      ...{ name: 'there', transport: 'stdio', launch: { kind: 'binary', command: NODE } },
      ...{ args: ['server.mjs'], cwd: HOME, hostId: id },
      env: [{ secretFormId: await form(key), key: 'SERVER_KEY' }],
    });

    const { providerId, modelId } = t.model;
    const permissions = {
      ...{ mode: 'full-access', audience: 'only-me', canSendMessages: false },
      ...{ canSpendMoney: false, canDeleteFiles: false, canPublish: false },
    };
    const agent = (
      await client.agents.create({
        form: tableForm(providerId, { modelId, name: 'There', permissions }),
      })
    ).value;
    /** In a conversation of its own, in the mode of the agent or in this one. */
    const send = async (words: string, permissionMode?: 'auto-edit') => {
      const { value: talk } = await client.conversations.create({
        ...{ kind: 'session', title: 'There', agentIds: [agent.id], hostId: id },
      });
      if (permissionMode) await client.conversations.update({ id: talk.id, permissionMode });
      const before = worked;
      const how = { uploadIds: [], delivery: 'queue' as const };
      const sent = await client.sessions.send({ conversationId: talk.id, text: words, ...how });
      return { runId: sent.value.runId!, asked: () => worked - before };
    };
    /** The servers there, but for the one that this computer started for the review over SSH. */
    const servers = async () => {
      const { out } = await container.exec(['ps', '-u', 'dev', '-o', 'pid=,ppid=,args=']);
      const all = out.split('\n').flatMap((line) => {
        const [, pid, parent, args] = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line) ?? [];
        return pid && parent && args ? [{ pid, parent, args }] : [];
      });
      const ofSsh = (pid: string): boolean => {
        const found = all.find((one) => one.pid === pid);
        return found !== undefined && (found.args.startsWith('sshd') || ofSsh(found.parent));
      };
      return all.filter(({ pid, args }) => args === `${NODE} server.mjs` && !ofSsh(pid));
    };
    return {
      ...{ t, id, until, agent, send, servers, tool, key },
      run: (runId: string) =>
        t.db.prepare('select status, error_code from runs where id = ?').get(runId),
      /** The child ends after the answer of the host. */
      servings: () => expect.poll(servers, PATIENCE),
    };
  }
  type There = Awaited<ReturnType<typeof open>>;

  /** A second model of a vendor for the agent, whose key goes to the host. */
  async function keyOf({ t }: There) {
    const { providers } = t.client;
    const key = makeCanary();
    const { id: connectionId } = (
      await providers.addConnection({ kind: 'catalog', brand: 'anthropic', name: 'Cloud' })
    ).value;
    const secretFormId = await keyForm(t.client, key);
    const made = await providers.addCredential({
      ...{ connectionId, secretFormId, kind: 'api-key', label: 'Key' },
    });
    expect((await providers.test({ credentialId: made.value.id })).value.ok).toBe(true);
    await providers.syncModels({ connectionId });
    const [model] = await providers.models({ connectionId, kind: 'chat' });
    await providers.setModelEnabled({ modelId: model!.id, enabled: true });
    await providers.setFallback({ modelId: model!.id, enabled: true, allowCrossing: true });
    return key;
  }
  /** An account of a vendor for the agent. */
  async function accountOf({ t, agent }: There, id: string, onHosts: boolean) {
    const { integrations } = t.client;
    const token = makeCanary();
    const accountId = await tokenAccount(t, id, token);
    await integrations.setAgentAccess({ id, agentId: agent.id, access: 'read', askFirst: false });
    await integrations.setAccountAgents({ id, accountId, agentIds: [agent.id] });
    if (onHosts) {
      const { value } = await integrations.setAllowOnHosts({ id, accountId, allow: true });
      if (!('challenge' in value)) throw new Error('no question');
      const { challenge } = value;
      await integrations.setAllowOnHosts({ id, accountId, allow: true, challenge });
    }
    return token;
  }
  /** The data folder of the host's Core, on this computer. */
  async function dataOf() {
    const { path, cleanup } = tempDir('koda-host-data-');
    onTestFinished(cleanup);
    const packed = await container.run([
      ...[
        'sh',
        '-c',
        `cd ${HOME}/.koda/n/*/data && tar --warning=no-file-changed -cf - . | base64`,
      ],
    ]);
    writeFileSync(join(path, 'data.tar'), Buffer.from(packed, 'base64'));
    execFileSync('tar', ['-xf', 'data.tar'], { cwd: path });
    execFileSync('rm', ['data.tar'], { cwd: path });
    return path;
  }

  it('L24b AC 34, L15 AC 32: no key of a run is on the disk of its host, during it and after it', async () => {
    const h = await open();
    const keys = {
      provider: await keyOf(h),
      server: h.key,
      token: await accountOf(h, 'vercel', true),
    };
    // This one stays at the desktop, so the host must not know it at all.
    const other = await accountOf(h, 'github', false);
    const all = [...Object.values(keys), other];
    // The search finds what is there.
    const proof = makeCanary();
    await container.run(['sh', '-c', `cat > /tmp/proof`], { input: `x${btoa(`y${proof}`)}` });
    expect((await placesOf(container, NODE, [proof])).found).toEqual(['/tmp/proof']);

    const answer = held(chatCompletionStream('llama', 'It looks good'));
    replies.push(uses(h.tool), answer.reply);
    const { runId, asked } = await h.send('Look');
    await h.until(asked).toBe(2);
    expect(await h.servers()).toHaveLength(1);
    const log = await container.run(['cat', `${HOME}/mcp-log`]);
    // It got its key, and only that one.
    const started = JSON.parse(log.trim().split('\n').at(-1)!) as { key: number; env: string[] };
    expect(started.key).toBe(keys.server.length);

    const look = async () => {
      const places = await placesOf(container, NODE, all);
      expect(places.files).toBeGreaterThan(1_000);
      expect(places.found).toEqual([]);
      const data = await dataOf();
      assertCanaryFreeSync({ markers: all, roots: [data] });
      return data;
    };
    const db = new Database(join(await look(), 'koda.db'), { readonly: true });
    onTestFinished(() => void db.close());
    const bundle = RunBundleV1Schema.parse(
      JSON.parse(
        String(db.prepare('select bundle_json from link_runs where run_id = ?').pluck().get(runId)),
      ),
    );
    expect(bundle.credentialRefs.map(({ kind }) => kind).sort()).toEqual([
      ...['integration', 'mcp-env', 'provider'],
    ]);
    expect(bundle.tools.mcpServers).toMatchObject([
      { name: 'there', env: [{ ref: expect.stringMatching(/^secret:\/\//), key: 'SERVER_KEY' }] },
    ]);
    // Each of them went there, and nothing else did.
    const sent = h.t.db
      .prepare('select credentials_sent from host_runs where run_id = ?')
      .pluck()
      .get(runId);
    expect(sent).toBe(1);

    answer.go();
    await h.until(() => h.run(runId)).toMatchObject({ status: 'completed' });
    await look();
  });

  it('L24b AC 93: after a stop or a cut of the copy, the host has no process of the run', async () => {
    const h = await open();
    replies.push(uses(h.tool), { hang: true });
    const first = await h.send('Look');
    await h.until(first.asked).toBe(2);
    expect(await h.servers()).toHaveLength(1);
    await h.t.client.runs.stop({ runId: first.runId });
    await h.servings().toEqual([]);
    await h.until(() => h.run(first.runId)).toMatchObject({ status: 'cancelled' });

    const next = held(uses(h.tool));
    replies.push(uses(h.tool), next.reply, { hang: true });
    // Each call asks, so that the run has a state to tell after the cut. Full access would ask for
    // none of them (L09 R5841).
    const second = await h.send('Again', 'auto-edit');
    const waiting = async () =>
      (await h.t.client.approvals.list({ state: 'pending' })).items.map(({ id }) => id);
    await h.until(waiting).toHaveLength(1);
    const [approvalId] = await waiting();
    await h.t.client.approvals.answer({ approvalId: approvalId!, answer: 'allow-once' });
    await h.until(second.asked).toBe(2);
    expect(await h.servers()).toHaveLength(1);
    const foreign = first.runId;
    lie(
      { p: { id: h.id, cores: () => coreLinksOf(h.t.core) } },
      ...(['sessions', 'events'] as const),
      (page: { events: { runId?: string; payload: object }[] }) => ({
        ...page,
        events: page.events.map((event) =>
          event.runId === second.runId
            ? { ...event, payload: { ...event.payload, runId: foreign } }
            : event,
        ),
      }),
    );
    next.go();
    await h
      .until(() => h.run(second.runId))
      .toMatchObject({ status: 'cancelled', error_code: 'host.mirror_invalid' });
    const state = () =>
      h.t.db.prepare('select state from host_runs where run_id = ?').pluck().get(second.runId);
    await h.until(state).toBe('ended');
    await h.servings().toEqual([]);
  });
});
