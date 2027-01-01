import { describe, expect, it } from 'vitest';
import {
  AutoCompactSchema,
  ConversationDetailSchema,
  ConversationSchema,
  ModelIdSchema,
  PERMISSION_MODES,
  permissionModeRank,
} from './conversation';

const CNV = 'cnv_01JH0000000000000000000000';
const AGT = 'agt_01JH0000000000000000000000';
const AT = '2026-12-11T10:00:00.000Z';

function conversationFixture(): Record<string, unknown> {
  return {
    id: CNV,
    kind: 'dm',
    title: 'Ada',
    titleSource: 'derived',
    tag: null,
    agentIds: [AGT],
    leadAgentId: AGT,
    origin: 'user',
    parentConversationId: null,
    hidden: false,
    modelId: null,
    providerConnectionId: null,
    effort: null,
    permissionMode: null,
    autoCompact: 'inherit',
    status: 'active',
    finishedAt: null,
    archivedAt: null,
    pinned: false,
    muted: false,
    queueState: 'open',
    preview: '',
    rev: 1,
    lastMessageId: null,
    lastMessageAt: null,
    unread: 0,
    createdAt: AT,
    updatedAt: AT,
  };
}

describe('ConversationSchema (L06 §2.1 M1 columns)', () => {
  it('accepts an M1 dm row', () => {
    expect(ConversationSchema.safeParse(conversationFixture()).success).toBe(true);
  });

  it('enforces the title (≤ 120) and preview (≤ 140) limits', () => {
    const row = conversationFixture();
    expect(ConversationSchema.safeParse({ ...row, title: 'x'.repeat(120) }).success).toBe(true);
    expect(ConversationSchema.safeParse({ ...row, title: 'x'.repeat(121) }).success).toBe(false);
    expect(ConversationSchema.safeParse({ ...row, preview: 'x'.repeat(140) }).success).toBe(true);
    expect(ConversationSchema.safeParse({ ...row, preview: 'x'.repeat(141) }).success).toBe(false);
  });

  it('accepts only the §4.3 statuses and the §2.1 kinds', () => {
    const row = conversationFixture();
    for (const status of ['active', 'finished', 'archived'])
      expect(ConversationSchema.safeParse({ ...row, status }).success).toBe(true);
    expect(ConversationSchema.safeParse({ ...row, status: 'deleted' }).success).toBe(false);
    expect(ConversationSchema.safeParse({ ...row, kind: 'group' }).success).toBe(false);
  });

  it('rejects ids of the wrong prefix', () => {
    const row = conversationFixture();
    expect(ConversationSchema.safeParse({ ...row, id: AGT }).success).toBe(false);
    expect(ConversationSchema.safeParse({ ...row, leadAgentId: CNV }).success).toBe(false);
  });

  it('caps members at 12 (L19 §2.1)', () => {
    const row = conversationFixture();
    expect(ConversationSchema.safeParse({ ...row, agentIds: Array(13).fill(AGT) }).success).toBe(
      false,
    );
  });
});

describe('RunView (M3)', () => {
  it('conversations.get admits an empty run list and refuses a malformed run', () => {
    const conversation = conversationFixture();
    expect(ConversationDetailSchema.safeParse({ conversation, runs: [] }).success).toBe(true);
    expect(ConversationDetailSchema.safeParse({ conversation, runs: [{ id: 'x' }] }).success).toBe(
      false,
    );
  });
});

describe('AutoCompactSchema (L07 §5.4)', () => {
  it('accepts inherit/auto/off and 0.50–0.95 in steps of 0.05', () => {
    for (const v of ['inherit', 'auto', 'off', 0.5, 0.55, 0.75, 0.9, 0.95])
      expect(AutoCompactSchema.safeParse(v).success).toBe(true);
  });

  it('rejects values off the range or the step', () => {
    for (const v of [0.45, 1, 0.77, 0, 'on', '0.50'])
      expect(AutoCompactSchema.safeParse(v).success).toBe(false);
  });
});

describe('ModelIdSchema (L04 §2.3)', () => {
  it('accepts <prv_id>:<slug> with colons and slashes in the slug', () => {
    expect(ModelIdSchema.safeParse('prv_01JH0000000000000000000000:openai/gpt:5').success).toBe(
      true,
    );
    expect(ModelIdSchema.safeParse('gpt-5').success).toBe(false);
    expect(ModelIdSchema.safeParse('prv_01JH0000000000000000000000:').success).toBe(false);
  });
});

describe('permission mode order (L09 §5.1)', () => {
  it('is plan < ask < auto-edit < full-access', () => {
    const ranks = PERMISSION_MODES.map(permissionModeRank);
    expect(ranks).toEqual([0, 1, 2, 3]);
    expect(permissionModeRank('full-access')).toBeGreaterThan(permissionModeRank('ask'));
  });
});
