import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect } from 'vitest';
import { keyForm } from '../../../../test/contract/key-form';
import { makeCanary } from '../../../../test/canaries';
import { tableForm } from '../../../../test/fixtures/agent-validation-table';
import { publish, thisRelease, type Release } from '../../../../test/fixtures/host-bundle';
import { startHostWithInit, type HostWithInit } from '../../../../test/fixtures/host-init';
import { realClock } from '../../kernel';
import { coreLinksOf } from '../compose';
import { hostsOf } from './m10-hosts-fixture';
import { desktopFixture } from './m4-fixture';

/**
 * A real host that works while its desktop is off (L24b §5.33): OpenSSH in a container without a
 * network and the Core of a release. Its clock is the real one, and its model answers inside.
 */

export const HOME = '/home/dev';
export const NODE = `${HOME}/fixture-node`;
const PROGRAM = process.env['KODA_HOST_NODE'] ?? process.execPath;
export const PATIENCE = { timeout: 60_000, interval: 100 };
/** The answers of a vendor. It writes down only whether the right key came. */
const MODEL = `
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { appendFileSync } from 'node:fs';
const line = (more) => 'data: ' + JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 0, model: 'llama', ...more }) + '\\n\\n';
createServer((request, answer) => {
  request.resume().on('end', () => {
    const key = (request.headers.authorization ?? '').replace('Bearer ', '');
    if (request.method === 'GET') return answer.setHeader('content-type', 'application/json').end('{"object":"list","data":[{"id":"llama","object":"model"}]}');
    appendFileSync('${HOME}/asked', createHash('sha256').update(key).digest('hex') + '\\n');
    answer.setHeader('content-type', 'text/event-stream');
    answer.write(line({ choices: [{ index: 0, delta: { role: 'assistant', content: 'Looked' } }] }));
    answer.write(line({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }));
    answer.write(line({ choices: [], usage: { prompt_tokens: 5, completion_tokens: 1, total_tokens: 6 } }));
    answer.end('data: [DONE]\\n\\n');
  });
}).listen(Number(process.argv[2]), '127.0.0.1');
`;

/** What a host says of its Core: its programs, its service and the last lines of both logs. */
const LOOK = `
echo '== programs'; ps -eo user,pid,ppid,etimes,stat,args | grep -v ' ps -eo'
echo '== files'; ls -la ${HOME}/.koda/n/*/run
echo '== service'; journalctl --no-pager --lines 400 | grep -iE 'koda|sh\\[|user@' | tail -n 60
echo '== log'; for log in ${HOME}/.koda/n/*/data/logs/*; do echo "$log"; grep -v 'migration applied' "$log" | tail -n 40; done
`;

/** Every 5 minutes, which is the shortest interval, and first `minutes` after now. */
export const everyFiveFrom = (minutes: number): string =>
  `${(new Date(realClock.now()).getUTCMinutes() + minutes) % 5}-59/5 * * * *`;

/** A container for each test of the suite that calls this. */
export function realHost(start: Parameters<typeof desktopFixture>[0]) {
  let release: Release;
  const desktop = desktopFixture(start, ...[undefined, undefined, undefined], () => ({
    config: () => ({ appVersion: release.version }),
    outside: () => ({ resourcesDir: release.resourcesDir }),
  }));
  let host: HostWithInit;
  beforeEach(async () => {
    host = await startHostWithInit();
    await host.container.put('dev', NODE, readFileSync(PROGRAM), '755');
    await host.container.put('dev', `${HOME}/model.mjs`, MODEL);
  }, 600_000);
  afterEach(async ({ task }) => {
    // The host is gone with the test, and only it knows why its Core did not start.
    if (task.result?.state === 'fail') console.error(await whatHappened());
    await host?.container.close();
  });
  const whatHappened = async () =>
    (await host?.container.exec(['sh', '-c', `${LOOK} 2>&1`]))?.out ?? 'no host';

  const as = (script: string) => host.container.exec(['sh', '-c', script], { user: 'dev' });
  /** The fake vendor of the desktop and this one have the same address, each on its own computer. */
  let port = '';
  const serveModel = () =>
    as(`setsid ${NODE} ${HOME}/model.mjs ${port} > /dev/null 2>&1 < /dev/null &`);
  const lines = async (script: string) => (await as(script)).out.split('\n').filter(Boolean);
  const cores = () => lines("pgrep -u dev -f 'core-cli[.]js serve'");

  const COUNT =
    "const {DatabaseSync:D}=require('node:sqlite');" +
    "console.log(new D(process.argv[1]).prepare('select count(*) as n from host_vault').get().n)";
  const rowsOfVault = async () =>
    Number(
      await host.container.run(
        ['sh', '-c', `exec ${NODE} --no-warnings -e "$0" ${HOME}/.koda/n/*/data/koda.db`, COUNT],
        { user: 'dev' },
      ),
    );

  async function open(crons: readonly string[]) {
    release = thisRelease();
    await publish(host.container, release);
    const t = await desktop(realClock.now());
    port = new URL(t.server.url).port;
    await serveModel();
    const { container } = host;
    const hosts = hostsOf(t, container.key);
    const id = await hosts.add('studio', { ...container.link, username: 'dev' });
    const until = <T>(ask: () => T) =>
      expect.poll(() => {
        t.clock.advance(50);
        return ask();
      }, PATIENCE);
    const { client } = t;
    await client.hosts.update({ id, patch: { mode: 'remote-core' } });
    await hosts.trust(id, { hostKey: { fingerprint: container.hostFingerprint } });
    await client.hosts.installCore({ id });
    const state = t.db.prepare('select core_state from hosts where id = ?').pluck();
    await until(() => state.get(id)).toBe('installed');
    await client.hosts.connect({ id });
    const link = () => coreLinksOf(t.core).status(id).state;
    await until(link).toBe('linked');

    const key = makeCanary();
    const { id: connectionId } = (
      await client.providers.addConnection({
        ...{ kind: 'custom', name: 'There', baseUrl: `${t.server.url}/v1` },
      })
    ).value;
    const { value: account } = await client.providers.addCredential({
      ...{ connectionId, secretFormId: await keyForm(client, key), kind: 'api-key', label: 'Key' },
    });
    expect((await client.providers.test({ credentialId: account.id })).value.ok).toBe(true);
    await client.providers.syncModels({ connectionId });
    const [model] = await client.providers.models({ connectionId, kind: 'chat' });
    await client.providers.setModelEnabled({ modelId: model!.id, enabled: true });
    t.db
      .prepare("update models set profile_json = json_set(profile_json, '$.contextWindow', 131072)")
      .run();
    const permissions = {
      ...{ mode: 'ask', audience: 'only-me', canSendMessages: false },
      ...{ canSpendMoney: false, canDeleteFiles: false, canPublish: false },
    };
    const agent = await client.agents.create({
      form: tableForm(connectionId, { modelId: model!.id, name: 'There', permissions }),
    });
    await client.hosts.setAutonomy({ id, enabled: true, ackVersion: 1, bootService: true });
    const boot = () => t.db.prepare('select boot_service from hosts where id = ?').pluck().get(id);
    await until(boot).toBe('installed');
    const installed = t.db.prepare('select state from host_installs where automation_id = ?');
    const automationIds: string[] = [];
    for (const cron of crons) {
      const { value: made } = await client.automations.create({
        ...{ name: 'Watch', agentId: agent.value.id, prompt: 'Look around' },
        ...{ trigger: { kind: 'schedule', cron, tz: 'UTC' } },
        destination: { kind: 'none', label: '' },
      });
      await client.automations.installOnHost({ id: made.id, hostId: id });
      await until(() => installed.pluck().get(made.id)).toBe('installed');
      automationIds.push(made.id);
    }
    const index = () => t.db.prepare('select state from host_vault_index').pluck().all();
    await until(index).toEqual(['present']);
    /** What the clock of the desktop is behind the one of the host. */
    const away = () => Math.max(0, realClock.now() - t.clock.now());
    return { t, away, id, until, link, key, boot, index, agentId: agent.value.id, automationIds };
  }

  return {
    open,
    ...{ lines, cores, serveModel, rowsOfVault },
    get container() {
      return host.container;
    },
    reboot: () => host.reboot(),
  };
}
