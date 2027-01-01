import { describe, expect, it } from 'vitest';
import { startFakeProviderServer } from '../../../../test/fake-provider-http';
import { lie, mirrorPair, said } from './m10-mirror-fixture';

/** Files that an agent makes on a host: its card comes with the log, its bytes when asked for. */

const TIME = { timeout: 60_000 };
const pair = mirrorPair(startFakeProviderServer);
const makes = (content: string, name = 'plan.md') => ({
  stream: [
    {
      toolCall: {
        name: 'create_artifact',
        args: { title: 'The plan', type: 'markdown', path: name, summary: 'Three steps', content },
      },
    },
  ],
  usage: { input: 9, output: 3 },
});

async function open() {
  const h = await pair({ writes: true });
  const { artifacts } = h.t.client;
  const files = async () => (await artifacts.list({ agentId: h.agentId, limit: 20 })).items;
  const view = (id: string) =>
    artifacts.content({ id: id as `art_${string}`, purpose: 'viewer' }) as Promise<object>;
  return { ...h, h, files, view };
}

describe.skipIf(process.platform === 'win32')('a file that an agent makes on a host', TIME, () => {
  it('L14 AC 25: it is "on host" until somebody opens it, and never a path of this computer', async () => {
    const { h, files, view } = await open();
    await h.load([makes('# Walrus'), said('Here it is')]);
    const conversationId = await h.talk();
    await h.ask(conversationId, 'Make a plan');
    const [file] = await files();
    expect(file).toMatchObject({
      ...{ title: 'plan.md', summary: 'Three steps', type: 'markdown', onHost: true },
      hostId: h.p.id,
      ...{ path: `remote/${h.p.id}/${file!.id}`, currentVersion: 1 },
      origin: { kind: 'conversation', id: conversationId, label: 'On the host' },
    });
    const { items } = await h.t.client.messages.list({ conversationId, limit: 20 });
    expect(items.flatMap(({ blocks }) => blocks)).toContainEqual({
      ...{ type: 'artifact', artifactId: file!.id, agentId: h.agentId },
    });
    expect(h.linkCalls()).not.toContain('hostlink.blobs.read');

    await h.away();
    await expect(view(file!.id)).rejects.toMatchObject({ code: 'host.offline' });
    await h.back();
    expect(await view(file!.id)).toMatchObject({ type: 'markdown', markdown: '# Walrus' });
    expect((await files())[0]).not.toHaveProperty('onHost');
    // It is here now, so the host is not needed.
    await h.away();
    expect(await view(file!.id)).toMatchObject({ markdown: '# Walrus' });
  });

  it('L14 §5.6: a new version from a later session is the same file', async () => {
    const { h, files, view } = await open();
    await h.load([
      ...[makes('# One'), said('First'), makes('# Two'), said('Second')],
      ...[makes('# Three'), said('Third')],
    ]);
    const conversationId = await h.talk();
    await h.ask(conversationId, 'Make a plan');
    await h.ask(conversationId, 'Better');
    const [file] = await files();
    expect(file).toMatchObject({ currentVersion: 2, onHost: true });
    expect(await view(file!.id)).toMatchObject({ markdown: '# Two' });

    await h.t.client.sessions.clear({ conversationId });
    await h.ask(conversationId, 'Once more');
    expect(await files()).toMatchObject([{ id: file!.id, currentVersion: 3, onHost: true }]);
    expect(h.mirror(conversationId).sync_state).toBe('live');
    expect(await view(file!.id)).toMatchObject({ markdown: '# Three' });
  });

  it('L14 AC 25: a host that names a file of this computer is cut off, and the file stays', async () => {
    const { h, files } = await open();
    await h.load([makes('# Walrus'), said('Here it is')]);
    const own = `art_${'0'.repeat(25)}1`;
    h.t.db
      .prepare(
        `insert into artifacts (id, agent_id, title, path, type, kind, source, extension, size_bytes,
           content_hash, mtime_ms, state_changed_at, created_at, updated_at)
         values (?, ?, 'Mine', '/home/me/mine.md', 'markdown', 'document', 'plain', 'md', 1, ?, 1, 1, 1, 1)`,
      )
      .run(own, h.agentId, 'a'.repeat(64));
    const swap = (text: unknown) =>
      JSON.parse(JSON.stringify(text).replaceAll(/art_[0-9A-Z]{26}/g, own)) as object;
    lie(h, 'sessions', 'events', swap);
    const conversationId = await h.talk();
    const { runId } = await h.send(conversationId, 'Make a plan');
    await h.until(() => h.mirror(conversationId).sync_state).toBe('detached');
    expect(h.run(runId!)).toMatchObject({ error_code: 'host.mirror_invalid' });
    const rows = h.t.db.prepare('select id, title, current_version from artifacts').all();
    expect(rows).toEqual([{ id: own, title: 'Mine', current_version: 1 }]);
    expect(await files()).toHaveLength(1);
  });
});
