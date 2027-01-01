import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  chatCompletionCall,
  chatCompletionStream,
  defaultRoutes,
  startFakeProviderServer,
  type FakeProviderServer,
} from '../../../../test/fake-provider-http';
import {
  earlierRelease,
  hasHostBundle,
  publish,
  thisRelease,
  type Release,
} from '../../../../test/fixtures/host-bundle';
import { buildImage, startSshContainer, type SshContainer } from '../../../../test/ssh-container';
import { coreLinksOf } from '../compose';
import { desktopFixture } from './m4-fixture';
import { hostsOf } from './m10-hosts-fixture';

/**
 * The Core that a release brings to a host, behind OpenSSH and on the oldest Debian that Koda
 * serves or on Alpine (L24b §5.13, L29 AC 18). Its clock is the real one, and its model is on this computer.
 */

let server: FakeProviderServer;
let release: Release;
const desktop = desktopFixture(
  async () => (server = await startFakeProviderServer([...defaultRoutes])),
  ...[undefined, undefined, undefined],
  () => ({
    config: () => ({ appVersion: release.version }),
    outside: () => ({ resourcesDir: release.resourcesDir }),
  }),
);
const CHAT = '/v1/chat/completions';
const requests = () => server.requests.filter(({ path }) => path === CHAT).length;
/** An answer that begins at once and ends when the test says so. */
function held() {
  let answer = () => {};
  const until = new Promise<void>((resolve) => (answer = resolve));
  return { pause: { chunks: 1, until }, answer: () => answer() };
}
const PATIENCE = { timeout: 60_000, interval: 50 };

describe.runIf(hasHostBundle)('the Core of a release on a host', { timeout: 180_000 }, () => {
  let container: SshContainer;
  beforeEach(async () => {
    container = await startSshContainer({ image: await buildImage('host') });
  }, 600_000);
  afterEach(() => container?.close());

  async function open() {
    const t = await desktop();
    const hosts = hostsOf(t, container.key);
    const id = await hosts.add('studio', { ...container.link, username: 'dev' });
    await t.client.hosts.update({ id, patch: { mode: 'remote-core' } });
    await hosts.trust(id, { hostKey: { fingerprint: container.hostFingerprint } });
    const until = <T>(ask: () => T) =>
      expect.poll(() => {
        t.clock.advance(50);
        return ask();
      }, PATIENCE);
    const { agent } = await t.chat('Local');
    const { value: talk } = await t.client.conversations.create({
      ...{ kind: 'session', title: 'There', agentIds: [agent.id], hostId: id },
    });
    const send = async (text: string) => {
      const how = { uploadIds: [], delivery: 'queue' as const };
      return (await t.client.sessions.send({ conversationId: talk.id, text, ...how })).value.runId!;
    };
    // The desktop has already looked at what its model can do.
    const before = requests();
    return {
      ...{ t, hosts, id, until, send, conversationId: talk.id },
      asked: () => requests() - before,
      run: (runId: string) =>
        t.db.prepare('select status from runs where id = ?').pluck().get(runId),
      core: () =>
        t.db
          .prepare('select core_state as state, core_version as version from hosts where id = ?')
          .get(id),
      link: () => coreLinksOf(t.core).status(id).state,
      processes: async () =>
        (await container.exec(['pgrep', '-u', 'dev', '-f', 'core-cli.js serve'])).out
          .split('\n')
          .filter(Boolean),
    };
  }

  it('L29 AC 18, L24b AC 39: a restart of the host in the middle of a run', async () => {
    release = thisRelease();
    await publish(container, release);
    const h = await open();
    server.script('POST', CHAT, { hang: true });
    const runId = await h.send('Hello');
    await h.until(h.asked).toBe(1);
    expect(h.core()).toEqual({ state: 'installed', version: release.version });
    expect(await h.processes()).toHaveLength(1);
    await container.restart();
    expect(await h.processes()).toEqual([]);
    await h.until(h.link).not.toBe('linked');
    await h.t.client.hosts.connect({ id: h.id });
    await h.until(h.link).toBe('linked');
    // It had not run for a minute, so a person says that it goes on (L06 §6.1).
    await h.until(() => h.run(runId)).toBe('interrupted');
    await h.t.client.runs.resume({ runId });
    await h.until(() => h.run(runId)).toBe('completed');
    expect(h.asked()).toBe(2);
  });

  it('L29 AC 18, S12: a run goes on after a minute without the link, and the desktop has its answer', async () => {
    release = thisRelease();
    await publish(container, release);
    const h = await open();
    const { pause, answer } = held();
    // The model is on this computer, so its call breaks with the link, and the host asks again.
    server.script('POST', CHAT, { ...chatCompletionStream('llama', 'Cut off'), pause });
    server.script('POST', CHAT, chatCompletionStream('llama', 'Done there'));
    const runId = await h.send('Take your time');
    await h.until(h.asked).toBe(1);
    const [process] = await h.processes();
    container.link.cut({ refuse: true });
    await h.until(h.link).not.toBe('linked');
    answer();
    h.t.clock.advance(60_000);
    expect(h.run(runId)).toBe('running');
    container.link.restore();
    await h.t.client.hosts.connect({ id: h.id });
    await h.until(h.link).toBe('linked');
    await h.until(() => h.run(runId)).toBe('completed');
    const { items } = await h.t.client.messages.list({ conversationId: h.conversationId });
    expect(JSON.stringify(items)).toContain('Done there');
    expect(h.asked()).toBe(2);
    // The Core over there is the one of before: a link is no part of its life.
    expect(await h.processes()).toEqual([process]);
  });

  it('L24b AC 38: the next release waits for the work of the one before, and takes over then', async () => {
    const next = thisRelease();
    const before = earlierRelease(next, '0.0.1');
    release = before;
    await publish(container, before, next);
    const h = await open();
    // A question is work, and unlike a model call it outlives the end of the desktop.
    const file = { path: 'notes.md', content: 'One\n' };
    server.script('POST', CHAT, chatCompletionCall('llama', 'write_file', file));
    server.script('POST', CHAT, chatCompletionStream('llama', 'Done there'));
    const runId = await h.send('Take your time');
    await h.until(() => h.run(runId)).toBe('waiting_approval');
    expect(h.core()).toEqual({ state: 'installed', version: '0.0.1' });
    const [process] = await h.processes();

    release = next;
    await h.t.restart();
    await h.t.client.hosts.connect({ id: h.id });
    await h.until(h.link).toBe('linked');
    await h.until(h.core).toEqual({ state: 'update_pending', version: '0.0.1' });
    expect(await h.processes()).toEqual([process]);
    const { items } = await h.t.client.approvals.list({});
    await h.t.client.approvals.answer({ approvalId: items[0]?.id ?? '', answer: 'allow-once' });
    await h.until(() => h.run(runId)).toBe('completed');
    await h.until(h.core).toEqual({ state: 'installed', version: next.version });
    await h.until(h.link).toBe('linked');
    expect(await h.processes()).not.toContain(process);
    const versions = await container.run(['sh', '-c', 'cat /home/dev/.koda/n/*/core-version']);
    expect(versions).toBe(`${next.version} 0.0.1\n`);
    const second = await h.send('And with the new one?');
    await h.until(() => h.run(second)).toBe('completed');
  });
});
