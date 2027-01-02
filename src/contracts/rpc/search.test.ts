import { isContractProcedure } from '@orpc/contract';
import { describe, expect, it } from 'vitest';
import { resolveMeta, type ProcedureMeta } from '../procedure-meta';
import { meta } from './meta';
import { isValidTopic } from '../topics';
import {
  InboxListInputSchema,
  SearchQueryInputSchema,
  conversationSearch,
  inConversation,
  latest,
  markRead,
  searchContract,
  searchMeta,
  snooze,
} from './search';

const ULID = '01JABCDEFGHJKMNPQRSTVWXYZ0';

function procedurePaths(router: object, prefix = ''): string[] {
  return Object.entries(router).flatMap(([key, value]: [string, unknown]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    if (isContractProcedure(value)) return [path];
    return typeof value === 'object' && value !== null ? procedurePaths(value, path) : [];
  });
}

const metas: Record<string, ProcedureMeta> = searchMeta;

function inputOf(procedure: unknown) {
  if (!isContractProcedure(procedure)) throw new TypeError('not a procedure');
  const schema = procedure['~orpc'].inputSchema;
  if (!schema) throw new TypeError('no input schema');
  return (value: unknown) => schema['~standard'].validate(value);
}

async function accepts(procedure: unknown, value: unknown): Promise<boolean> {
  const result = await inputOf(procedure)(value);
  return !result.issues;
}

describe('searchMeta (L01 §3.2, L25 §3)', () => {
  it('covers exactly the nine M1 procedures (breakdown §2.2) and `inbox.clear` (M12)', () => {
    expect(procedurePaths(searchContract).sort()).toEqual(Object.keys(searchMeta).sort());
    expect(Object.keys(searchMeta).sort()).toEqual([
      'inbox.clear',
      'inbox.counts',
      'inbox.latest',
      'inbox.list',
      'inbox.markAllRead',
      'inbox.markRead',
      'inbox.snooze',
      'inbox.unsnooze',
      'search.query',
      'search.rebuild',
    ]);
  });

  it('keeps the M7 searches and `needsYou.*` in the metadata of their own milestone', () => {
    for (const path of ['search.inConversation', 'search.home', 'needsYou.list', 'needsYou.count'])
      expect(Object.keys(searchMeta)).not.toContain(path);
    expect(procedurePaths(conversationSearch)).toEqual(['inConversation', 'home']);
    expect(meta['search.inConversation']).toMatchObject({ since: '0.8', sensitive: true });
    expect(meta['search.home']).toMatchObject({ since: '0.8', sensitive: false });
  });

  it('makes search.rebuild local-only and everything else remote-allowed with a scope', () => {
    expect(searchMeta['search.rebuild'].access).toBe('local-only');
    for (const [path, m] of Object.entries(metas)) {
      if (path === 'search.rebuild') continue;
      expect(m.access, path).toBe('remote-allowed');
      expect(m.scope, path).toBe('read');
    }
  });

  it('marks nothing sensitive and runs search.query on a read worker', () => {
    for (const [path, m] of Object.entries(metas))
      expect(resolveMeta(m).sensitive, path).toBe(false);
    expect(resolveMeta(searchMeta['search.query']).heavy).toBe(true);
  });

  it('gives every query valid invalidation topics', () => {
    for (const [path, m] of Object.entries(metas)) {
      if (m.kind !== 'query') continue;
      const topics = resolveMeta(m).topics({});
      expect(topics.length, path).toBeGreaterThan(0);
      for (const topic of topics) expect(isValidTopic(topic), `${path}: ${topic}`).toBe(true);
    }
    expect(resolveMeta(searchMeta['search.query']).topics({})).toEqual([
      'agents',
      'conversations',
      'artifacts',
      'repos',
      'worktrees',
      'pulls',
      'integrations',
      'git-profiles',
      'tasks',
      'automations',
    ]);
    expect(resolveMeta(searchMeta['inbox.list']).topics({ filter: 'all' })).toEqual(['inbox']);
  });

  it('keeps inputs small', () => {
    for (const [path, m] of Object.entries(metas))
      expect(resolveMeta(m).maxInputBytes, path).toBeLessThanOrEqual(65_536);
  });
});

describe('search.query input (L25 §3.1)', () => {
  it('limits q to 1–200 chars and limit to 1–50', () => {
    const ok = (v: unknown) => SearchQueryInputSchema.safeParse(v).success;
    expect(ok({ q: 'nova' })).toBe(true);
    expect(ok({ q: 'x'.repeat(200), scope: 'channels', limit: 50 })).toBe(true);
    expect(ok({ q: '' })).toBe(false);
    expect(ok({ q: 'x'.repeat(201) })).toBe(false);
    expect(ok({ q: 'nova', limit: 0 })).toBe(false);
    expect(ok({ q: 'nova', limit: 51 })).toBe(false);
  });

  it('accepts Core scopes only and rejects unknown fields', () => {
    const ok = (v: unknown) => SearchQueryInputSchema.safeParse(v).success;
    for (const scope of ['agents', 'conversations', 'channels', 'messages', 'artifacts'])
      expect(ok({ q: 'a', scope }), scope).toBe(true);
    expect(ok({ q: 'a', scope: 'commands' })).toBe(false);
    expect(ok({ q: 'a', scope: 'settings' })).toBe(false);
    expect(ok({ q: 'a', extra: 1 })).toBe(false);
  });
});

describe('search.inConversation input (L25 §3.1)', () => {
  it('limits the words and the page', async () => {
    const input = { conversationId: `cnv_${ULID}`, q: 'nova' };
    expect(await accepts(inConversation, input)).toBe(true);
    expect(await accepts(inConversation, { ...input, limit: 101 })).toBe(false);
    expect(await accepts(inConversation, { ...input, q: '' })).toBe(false);
    expect(await accepts(inConversation, { ...input, q: 'x'.repeat(201) })).toBe(false);
    expect(await accepts(inConversation, { q: 'nova' })).toBe(false);
  });
});

describe('inbox inputs (L25 §3.1, §3.2)', () => {
  it('pages inbox.list at ≤ 100 with the five filters', () => {
    const ok = (v: unknown) => InboxListInputSchema.safeParse(v).success;
    for (const filter of ['all', 'needs-you', 'mentions', 'finished', 'failed'])
      expect(ok({ filter, limit: 100 }), filter).toBe(true);
    expect(ok({ filter: 'notice' })).toBe(false);
    expect(ok({ filter: 'all', limit: 101 })).toBe(false);
    expect(ok({})).toBe(false);
  });

  it('caps inbox.latest at 10', async () => {
    expect(await accepts(latest, {})).toBe(true);
    expect(await accepts(latest, { count: 10 })).toBe(true);
    expect(await accepts(latest, { count: 11 })).toBe(false);
  });

  it('marks 1–500 inb ids read with an optional idempotency key', async () => {
    const ids = (n: number) => Array.from({ length: n }, () => `inb_${ULID}`);
    expect(await accepts(markRead, { ids: ids(500), read: true, idempotencyKey: ULID })).toBe(true);
    expect(await accepts(markRead, { ids: ids(501), read: true })).toBe(false);
    expect(await accepts(markRead, { ids: [], read: false })).toBe(false);
    expect(await accepts(markRead, { ids: [`cnv_${ULID}`], read: true })).toBe(false);
  });

  it('snoozes one item with an optional ISO until', async () => {
    expect(await accepts(snooze, { id: `inb_${ULID}` })).toBe(true);
    expect(await accepts(snooze, { id: `inb_${ULID}`, until: '2026-12-11T13:00:00.000Z' })).toBe(
      true,
    );
    expect(await accepts(snooze, { id: `inb_${ULID}`, until: 'tomorrow' })).toBe(false);
  });
});
