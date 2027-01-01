import { describe, expect, it } from 'vitest';
import { fuzzyMatch } from '../lib/fuzzy';
import { InboxItemSchema } from './inbox';
import { InAppRouteSchema, MatchRangeSchema, SearchHitSchema, SearchResultSchema } from './search';

const ULID = '01JABCDEFGHJKMNPQRSTVWXYZ0';
const agentHit = {
  id: `agent:agt_${ULID}`,
  kind: 'agent',
  entityId: `agt_${ULID}`,
  title: 'Nova',
  ranges: [[0, 3]],
  href: `/agents/agt_${ULID}`,
  score: 12.5,
} as const;

describe('SearchHit (L25 §3.1)', () => {
  it('accepts an agent and a conversation hit', () => {
    expect(SearchHitSchema.safeParse(agentHit).success).toBe(true);
    const conversation = {
      ...agentHit,
      id: `conversation:cnv_${ULID}`,
      kind: 'conversation',
      entityId: `cnv_${ULID}`,
      subtitle: { key: 'search.conversation.channel', params: { members: 3 } },
      at: '2026-12-11T10:00:00.000Z',
      href: `/chat/cnv_${ULID}?message=msg_${ULID}`,
    };
    expect(SearchHitSchema.safeParse(conversation).success).toBe(true);
  });

  it('ties the entity id prefix to the kind', () => {
    expect(SearchHitSchema.safeParse({ ...agentHit, entityId: `cnv_${ULID}` }).success).toBe(false);
  });

  it('has no later-milestone kinds at M1', () => {
    expect(SearchHitSchema.safeParse({ ...agentHit, kind: 'task' }).success).toBe(false);
  });

  it('accepts the ranges the shared fuzzy scorer returns', () => {
    const title = 'Pay button ignores first tap on Safari';
    const match = fuzzyMatch('pay saf', title);
    expect(match).not.toBeNull();
    const hit = { ...agentHit, title, ranges: match?.ranges ?? [] };
    expect(SearchHitSchema.safeParse(hit).success).toBe(true);
  });

  it('rejects empty or inverted ranges and titles over 300 chars', () => {
    expect(MatchRangeSchema.safeParse([3, 3]).success).toBe(false);
    expect(MatchRangeSchema.safeParse([4, 2]).success).toBe(false);
    expect(SearchHitSchema.safeParse({ ...agentHit, title: 'x'.repeat(301) }).success).toBe(false);
  });

  it('caps a group at 50 hits', () => {
    const items = Array.from({ length: 51 }, () => agentHit);
    expect(
      SearchResultSchema.safeParse({ groups: [{ id: 'agents', total: 51, items }] }).success,
    ).toBe(false);
    expect(
      SearchResultSchema.safeParse({ groups: [{ id: 'agents', total: 51, items: items.slice(1) }] })
        .success,
    ).toBe(true);
  });
});

describe('InAppRoute (L25 §5.6)', () => {
  it('accepts in-app routes only', () => {
    for (const ok of [
      '/inbox',
      '/settings/safety',
      '/code/rep/pulls/412',
      '/agents/x?dialog=audience',
    ])
      expect(InAppRouteSchema.safeParse(ok).success, ok).toBe(true);
    for (const bad of ['https://evil.test/', '//evil.test', 'chat/x', '/a b', '/a\\b', ''])
      expect(InAppRouteSchema.safeParse(bad).success, bad).toBe(false);
  });
});

describe('InboxItem (L25 §9)', () => {
  const item = {
    id: `inb_${ULID}`,
    kind: 'notice',
    title: { key: 'inbox.budget_warned', params: { scope: 'agent-day' } },
    body: null,
    href: '/reports',
    count: 1,
    at: '2026-12-11T10:00:00.000Z',
    read: false,
  } as const;

  it('carries Text title and body and the notice kind', () => {
    expect(InboxItemSchema.safeParse(item).success).toBe(true);
    expect(
      InboxItemSchema.safeParse({ ...item, kind: 'failed', variant: 'held', body: { raw: 'x' } })
        .success,
    ).toBe(true);
  });

  it('rejects plain-string titles, a zero count and an oversized detail', () => {
    expect(InboxItemSchema.safeParse({ ...item, title: 'Budget warned' }).success).toBe(false);
    expect(InboxItemSchema.safeParse({ ...item, count: 0 }).success).toBe(false);
    expect(InboxItemSchema.safeParse({ ...item, detail: 'x'.repeat(4_001) }).success).toBe(false);
  });

  it('rejects an unknown variant or a non-inb id', () => {
    expect(InboxItemSchema.safeParse({ ...item, variant: 'other' }).success).toBe(false);
    expect(InboxItemSchema.safeParse({ ...item, id: `agt_${ULID}` }).success).toBe(false);
  });
});
