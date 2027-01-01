import { basename } from 'node:path';
import type { KodaClient } from '@koda/contracts/rpc';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tableForm } from '../../../../test/fixtures/agent-validation-table';
import {
  chatCompletionCall,
  chatCompletionStream,
  defaultRoutes,
  startFakeProviderServer,
  type FakeProviderServer,
} from '../../../../test/fake-provider-http';
import {
  hasHostBundle,
  nodeArchive,
  publish,
  shelf,
  thisRelease,
  type Release,
} from '../../../../test/fixtures/host-bundle';
import { npmRegistry, SCRIPT_RAN } from '../../../../test/fixtures/npm-registry';
import { buildImage, startSshContainer, type SshContainer } from '../../../../test/ssh-container';
import { managedRuntimePin } from '../../mcp';
import { call, done, withHostAgent } from './m10-host-agent-fixture';
import { during } from './m10-host-cli-fixture';
import { hostsOf } from './m10-hosts-fixture';
import { person } from './m10-mirror-mcp-fixture';
import { desktopFixture, POLL, turn } from './m4-fixture';

/**
 * An npm server on a computer without Node, behind OpenSSH (L24b §5.34): the Node of the vendor, its
 * npm, and a registry inside the container.
 */

const HOME = '/home/dev';
const pin = managedRuntimePin('node', { os: 'linux', arch: 'x64' });
const NODE = `${HOME}/.koda/runtime/node-${pin.version}/bin/node`;

type Registry = Awaited<ReturnType<typeof npmRegistry>>;
/** What the registry says about the package, on this computer. */
const metadata = (registry: () => Registry) => ({
  registries: true,
  transport: {
    checkOAuth: () => Promise.reject(new Error('no sign-in in this test')),
    send: () => {
      const { version, integrity } = registry();
      return Promise.resolve(Response.json({ version, dist: { integrity } }));
    },
  },
});
const withoutNode = async () => {
  const container = await startSshContainer({ image: await buildImage('host'), sandbox: true });
  await shelf(container, { [basename(pin.url)]: nodeArchive(basename(pin.url)) });
  return container;
};
/** The managed Node, after the yes of a person. */
async function bringNode({ hosts }: KodaClient, id: `hst_${string}`) {
  const { jobId } = (await hosts.installRuntime({ id, kind: 'node' })).value;
  let last: unknown;
  for await (const frame of await hosts.job({ jobId })) {
    if (frame.type === 'items') last = frame.items.at(-1);
    if (frame.type === 'end') break;
  }
  expect(last).toEqual(expect.objectContaining({ done: true, pct: 100 }));
  expect(last).not.toHaveProperty('error');
}

describe.runIf(hasHostBundle)('an npm server on a host without Node', { timeout: 180_000 }, () => {
  let container: SshContainer;
  let registry: Registry;
  beforeAll(async () => {
    container = await withoutNode();
  }, 600_000);
  afterAll(() => container?.close());

  const start = withHostAgent(
    () => startFakeProviderServer([...defaultRoutes]),
    () => ({
      key: container.key,
      server: {
        ...container.link,
        username: 'dev',
        hostKey: { fingerprint: container.hostFingerprint },
        link: container.link,
        home: HOME,
      },
    }),
  );
  const has = async (path: string) =>
    (await container.exec(['test', '-e', path], { user: 'dev' })).code === 0;

  it('L24b AC 56: takes the Node of Koda after a yes, and answers a call', async () => {
    const release = thisRelease();
    const s = await start({
      resourcesDir: release.resourcesDir,
      connections: metadata(() => registry),
    });
    registry = await npmRegistry(container, s.t.clock.now());
    const { mcp } = s.t.client;
    const create = () =>
      during(
        s,
        mcp.createServer({
          ...{ name: 'example', transport: 'stdio', scope: { kind: 'workspace' } },
          ...{ hostId: s.id, launch: { kind: 'npm', name: registry.name } },
        }),
      );
    await expect(create()).rejects.toMatchObject({ code: 'mcp.runtime_missing' });
    expect(await has(`${HOME}/.koda/runtime`)).toBe(false);

    await bringNode(s.t.client, s.id);
    await registry.open(NODE);

    const { id, configHash } = (await create()).value;
    expect(await registry.asked()).toEqual([
      expect.stringContaining('GET /example'),
      expect.stringContaining('.tgz'),
    ]);
    // The script of the package did not run in the review.
    expect(await has(SCRIPT_RAN)).toBe(false);
    await mcp.consent({ id, configHash });
    const { value } = await during(s, mcp.previewTools({ id }));
    await mcp.setEnabled({ id, enabled: true, toolsHash: value.toolsHash });
    await s.t.load([turn([call(value.tools[0]?.exposedName ?? '', {})]), done]);
    const { runId } = await s.send(await s.session(), 'Look');
    if (!runId) throw new Error('nothing started');
    await expect
      .poll(() => {
        s.t.clock.advance(50);
        return s.run(runId);
      }, POLL)
      .toMatchObject({ status: 'completed' });
    expect(s.calls(runId)).toMatchObject([{ status: 'done' }]);
    expect(await s.results()).toContain(`${NODE} v${pin.version}`);
  });
});

describe.runIf(hasHostBundle)('and with a Core of its own', { timeout: 180_000 }, () => {
  let container: SshContainer;
  let registry: Registry;
  let server: FakeProviderServer;
  let release: Release;
  beforeAll(async () => void (container = await withoutNode()), 600_000);
  afterAll(() => container?.close());
  const desktop = desktopFixture(
    async () => (server = await startFakeProviderServer([...defaultRoutes])),
    ...[undefined, undefined, undefined],
    () => {
      release = thisRelease();
      const { version: appVersion, resourcesDir } = release;
      return {
        config: () => ({ appVersion }),
        outside: () => ({ resourcesDir }),
        connections: metadata(() => registry),
      };
    },
  );

  it('L24b AC 56: the Core there installs what was reviewed with the same Node', async () => {
    const t = await desktop();
    const { client } = t;
    await publish(container, release);
    registry = await npmRegistry(container, t.clock.now());
    const hosts = hostsOf(t, container.key);
    const id = await hosts.add('studio', { ...container.link, username: 'dev' });
    await client.hosts.update({ id, patch: { mode: 'remote-core' } });
    await hosts.trust(id, { hostKey: { fingerprint: container.hostFingerprint } });
    const until = <T>(ask: () => T) =>
      expect.poll(
        () => {
          t.clock.advance(50);
          return ask();
        },
        { timeout: 60_000, interval: 50 },
      );
    await bringNode(client, id);
    await registry.open(NODE);
    const { tool } = await person({ t, until }).approve({
      ...{ name: 'there', transport: 'stdio', hostId: id },
      launch: { kind: 'npm', name: registry.name },
    });

    const { providerId, modelId } = t.model;
    const permissions = {
      ...{ mode: 'full-access', audience: 'only-me', canSendMessages: false },
      ...{ canSpendMoney: false, canDeleteFiles: false, canPublish: false },
    };
    const form = tableForm(providerId, { modelId, name: 'There', permissions });
    const agent = (await client.agents.create({ form })).value;
    const { value: talk } = await client.conversations.create({
      ...{ kind: 'session', title: 'There', agentIds: [agent.id], hostId: id },
    });
    const seen = chatCompletionStream('llama', 'It works');
    server.script('POST', '/v1/chat/completions', chatCompletionCall('llama', tool), seen);
    const { value } = await client.sessions.send({
      ...{ conversationId: talk.id, text: 'Look', uploadIds: [], delivery: 'queue' },
    });
    const run = t.db.prepare('select status from runs where id = ?').pluck();
    await until(() => run.get(value.runId!)).toBe('completed');
    // The answer of the server went to the model: its Node, and nothing of its script.
    expect(JSON.stringify(server.requests.at(-1)?.body)).toContain(`${NODE} v${pin.version}`);
    const has = await container.exec(['test', '-e', SCRIPT_RAN], { user: 'dev' });
    expect(has.code).toBe(1);
  });
});
