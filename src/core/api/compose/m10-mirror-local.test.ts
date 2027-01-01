import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { RunBundleV1Schema, type RunBundleV1 } from '@koda/contracts/link/run-bundle';
import { tableForm } from '../../../../test/fixtures/agent-validation-table';
import {
  chatCompletionStream,
  defaultRoutes,
  startFakeProviderServer,
  type FakeProviderServer,
} from '../../../../test/fake-provider-http';
import { canonicalJson } from '../../kernel';
import { mirrorPair, said } from './m10-mirror-fixture';

/** A run on a host with a model that a server of this computer has (L24b §5.15). */

const TIME = { timeout: 30_000 };
let server: FakeProviderServer;
const pair = mirrorPair(async () => (server = await startFakeProviderServer([...defaultRoutes])));
const CHAT = '/v1/chat/completions';

/** The same bundle with values of the environment, until it has this size. */
function padded(bundle: RunBundleV1, bytes: number): RunBundleV1 {
  const sizeOf = (env: RunBundleV1['tools']['env']) =>
    canonicalJson({ ...bundle, tools: { ...bundle.tools, env } }).length;
  const env: { key: string; value: string }[] = [];
  while (sizeOf(env) < bytes)
    env.push({ key: `K${String(env.length)}`, value: 'x'.repeat(32_768) });
  const last = env.at(-1)!;
  last.value = last.value.slice(sizeOf(env) - bytes);
  return { ...bundle, tools: { ...bundle.tools, env } };
}

async function open(options: Parameters<typeof pair>[0] = {}) {
  const h = await pair(options);
  const { t } = h.p;
  const form = tableForm(t.model.providerId, { modelId: t.model.modelId, name: 'Local' });
  const { id } = (await t.client.agents.create({ form })).value;
  const run = join(h.p.home, '.koda/n', readdirSync(join(h.p.home, '.koda/n'))[0]!, 'run');
  /** What leads out of the host to a server of the desktop. */
  const ways = () => readdirSync(run).filter((name) => name.startsWith('provider-'));
  const chats = () => server.requests.filter(({ path }) => path === CHAT).length;
  /** The server says the first words and waits for the test. */
  function slow() {
    let go = (): void => undefined;
    const until = new Promise<void>((resolve) => (go = resolve));
    const reply = { ...chatCompletionStream('local', 'From this computer.') };
    server.script('POST', CHAT, { ...reply, pause: { chunks: 1, until } });
    return () => go();
  }
  return { h, t, run, ways, chats, slow, talk: () => h.talk('Local', id) };
}

describe.skipIf(process.platform === 'win32')('a model server of the desktop', TIME, () => {
  it('L24b AC 109: a host reaches it over a socket of its own, while a run needs it', async () => {
    const { h, run, ways, chats, slow, talk } = await open();
    const conversationId = await talk();
    const go = slow();
    const { runId } = await h.send(conversationId, 'Hello');
    await h.until(chats).toBe(1);
    const [name] = ways();
    expect(ways()).toEqual([expect.stringMatching(/^provider-[0-9a-f]{10}\.sock$/)]);
    const socket = lstatSync(join(run, name!));
    expect(socket.isSocket()).toBe(true);
    expect(lstatSync(run).mode & 0o777).toBe(0o700);
    expect(h.p.server.log.forwards.map(String).join()).not.toContain('127.0.0.1');
    go();
    await h.until(() => h.run(runId)).toMatchObject({ status: 'completed' });
    await h
      .until(async () => (await h.said(conversationId)).find(({ author }) => author === 'agent'))
      .toMatchObject({ text: 'From this computer.' });
    await h.until(ways).toEqual([]);
  });

  it('L24b AC 109: a port takes its place where the server forwards no sockets', async () => {
    const { h, run, ways, chats, slow, talk } = await open({
      server: { forwarding: { streamLocal: false } },
    });
    const conversationId = await talk();
    const go = slow();
    const { runId } = await h.send(conversationId, 'Hello');
    await h.until(chats).toBe(1);
    const [name] = ways();
    expect(ways()).toEqual([expect.stringMatching(/^provider-[0-9a-f]{10}\.port$/)]);
    expect(lstatSync(join(run, name!)).mode & 0o777).toBe(0o600);
    expect(Number(readFileSync(join(run, name!), 'utf8'))).not.toBe(server.port);
    go();
    await h.until(() => h.run(runId)).toMatchObject({ status: 'completed' });
    await h.until(ways).toEqual([]);
  });

  it('L24b AC 109: a host takes a bundle of 4 MiB, and none that is one byte longer', async () => {
    const { h } = await open();
    await h.load([said('Hello')]);
    const conversationId = await h.talk();
    await h.ask(conversationId, 'Hi');
    const text = h.host.prepare('select bundle_json from link_runs').pluck().get() as string;
    const { run, session } = RunBundleV1Schema.parse(JSON.parse(text));
    const names = [run.id, run.input.messageId, session.conversationId];
    /** The same work under names that the host does not know. */
    const bundle = RunBundleV1Schema.parse(
      JSON.parse(names.reduce((all, id) => all.replaceAll(id, id.replace(/.$/, '0')), text)),
    );
    const { start } = h.p.cores().current(h.p.id)!.call.hostlink.runs;
    const limit = 4 * 1024 * 1024;
    await expect(start({ bundle: padded(bundle, limit + 1) })).rejects.toMatchObject({
      code: 'host.bundle_too_large',
    });
    await expect(start({ bundle: padded(bundle, limit) })).resolves.toMatchObject({
      accepted: true,
    });
  });

  it('L24b §5.15: a new link leads there again for the run that goes on', async () => {
    const { h, ways, chats, slow, talk } = await open();
    const conversationId = await talk();
    const go = slow();
    const { runId } = await h.send(conversationId, 'Hello');
    await h.until(chats).toBe(1);
    await h.away();
    go();
    await h.back();
    await h.until(chats).toBe(2);
    await h.until(() => h.run(runId)).toMatchObject({ status: 'completed' });
    await h.until(ways).toEqual([]);
  });
});
