import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { prKey } from '../code/shared';
import { createMockCore, fixtureId } from '..';
import { installCrypto } from '../context/test-files';
installCrypto();

const core = () => createMockCore({ params: new URLSearchParams('live=off') });

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('mock search.query (L25 §3.1)', () => {
  it('L25 §5.1: returns project routes and only the selected account’s cached pull text', async () => {
    const c = core();
    try {
      const repoId = fixtureId('rep', 'acme-web');
      const pull = await c.client.code.getPull({ repoId, number: 412 });
      const repo = c.state.code.repo(repoId);
      const route = '/code/' + repoId;
      const hits = async (q: string) =>
        (await c.client.search.query({ q })).groups.flatMap((group) => group.items);
      expect(await hits(repo.name)).toContainEqual(
        expect.objectContaining({ kind: 'repo', entityId: repoId, href: route }),
      );
      const key = prKey(repoId, 412);
      const target = expect.objectContaining({
        kind: 'pull',
        entityId: repoId + '#412',
        href: route + '/pulls/412',
      });
      expect(await hits('#412')).toContainEqual(target);
      c.state.code.pulls.set(key, {
        ...pull,
        body: 'uniqueforgeprobe ' + 'x'.repeat(4096) + ' outsideprefixprobe',
      });
      expect(await hits('uniqueforgeprobe')).toContainEqual(target);
      expect(await hits('outsideprefixprobe')).not.toContainEqual(target);
      c.state.code.pullAccounts.set(key, fixtureId('acc', 'another-account'));
      expect(await hits('#412')).not.toContainEqual(target);
      expect(await hits('uniqueforgeprobe')).not.toContainEqual(target);
    } finally {
      c.dispose();
    }
  });
  it('L25 AC 3: folds messages into visible conversations with bounded UTF-16 snippet ranges', async () => {
    const c = core(),
      conversationId = fixtureId('cnv', 'dm-nova');
    const log = c.sim.sessions.log(conversationId);
    const text = ' middle'.repeat(100) + ' 𝄞 Árvore🔑 ' + ' pear'.repeat(300);
    const hit = c.sim.sessions.addMessage(log, { kind: 'user' }, [
      { type: 'text', markdown: text },
    ]);
    const query = () => c.client.search.query({ scope: 'messages', q: 'arvore' });
    const groups = (await query()).groups;
    const item = groups.flatMap((g) => g.items).find((item) => item.entityId === conversationId);
    expect(item).toMatchObject({
      href: '/chat/' + conversationId + '?message=' + hit.id,
      ranges: [],
    });
    const { snippet, snippetRanges } = item as unknown as {
      snippet: string;
      snippetRanges: [number, number][];
    };
    expect(snippet.length).toBeLessThanOrEqual(120);
    expect(snippetRanges.map(([left, right]) => snippet.slice(left, right))).toEqual(['Árvore']);
    c.state.conversation(conversationId).hidden = true;
    expect((await query()).groups).toEqual([]);
    c.dispose();
  });
  it('L14 searches current artifact names and content and drops deleted records', async () => {
    const c = core(),
      agentId = fixtureId('agt', 'nova');
    const path = c.state.agent(agentId).storage.outputDir + '/Orchardbrief.md';
    c.state.files.output(agentId, path, new TextEncoder().encode('golden berry harvest'));
    const {
      value: { id },
    } = await c.client.artifacts.track({ agentId, path });
    const query = async (q: string) =>
      (await c.client.search.query({ q, scope: 'artifacts' })).groups.flatMap((g) => g.items);
    expect(await query('Orchardbrief')).toMatchObject([
      { entityId: id, href: '/agents/' + agentId + '?artifact=' + id },
    ]);
    expect(await query('berry')).toMatchObject([
      { entityId: id, snippet: 'golden berry harvest', snippetRanges: [[7, 12]] },
    ]);
    await c.client.artifacts.delete({ ids: [id] });
    expect(await query('Orchardbrief')).toEqual([]);
    await c.client.artifacts.restore({ ids: [id] });
    expect(await query('Orchardbrief')).toHaveLength(1);
    c.dispose();
  });
  it('finds an agent by title with highlight ranges', async () => {
    const out = await core().client.search.query({ q: 'nov' });
    const agents = out.groups.find((group) => group.id === 'agents');
    const hit = agents?.items.find((item) => item.entityId === fixtureId('agt', 'nova'));
    expect(hit?.ranges.length).toBeGreaterThan(0);
  });

  it('keeps an unscoped group to five hits and scopes with a prefix', async () => {
    const out = await core().client.search.query({ q: 'a' });
    for (const group of out.groups) expect(group.items.length).toBeLessThanOrEqual(5);
    const scoped = await core().client.search.query({ q: '@a' });
    expect(scoped.groups.every((group) => group.id === 'agents')).toBe(true);
  });
});
