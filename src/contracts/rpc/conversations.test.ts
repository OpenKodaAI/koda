import { isContractProcedure } from '@orpc/contract';
import { describe, expect, it } from 'vitest';
import { isValidTopic } from '../topics';
import { resolveMeta } from '../procedure-meta';
import {
  CreateInputSchema,
  ListInputSchema,
  MarkReadInputSchema,
  StatusInputSchema,
  UpdateInputSchema,
  conversationsContract,
  conversationsMeta,
  updateAccessFor,
  type UpdateAccessRow,
} from './conversations';

const CNV = 'cnv_01JH0000000000000000000000';
const AGT = 'agt_01JH0000000000000000000000';
const MSG = 'msg_01JH0000000000000000000000';

function procedurePaths(router: object, prefix = ''): string[] {
  return Object.entries(router).flatMap(([key, value]: [string, unknown]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    if (isContractProcedure(value)) return [path];
    return typeof value === 'object' && value !== null ? procedurePaths(value, path) : [];
  });
}

const PRV_A = 'prv_01JF000000000000000000000A';
const PRV_B = 'prv_01JF000000000000000000000B';

describe('conversations contract metadata (L01 §3.2, L06 §3)', () => {
  it('declares exactly the 10 M1 procedures, each with metadata', () => {
    const paths = procedurePaths(conversationsContract).sort();
    expect(paths).toEqual(Object.keys(conversationsMeta).sort());
    expect(paths).toEqual(
      [
        'list',
        'get',
        'create',
        'update',
        'markRead',
        'markUnread',
        'finish',
        'archive',
        'reopen',
        'delete',
      ]
        .map((p) => `conversations.${p}`)
        .sort(),
    );
  });

  it('marks only delete local-only and gives every remote procedure a scope (AC 31)', () => {
    for (const [path, m] of Object.entries(conversationsMeta)) {
      const r = resolveMeta(m);
      if (path === 'conversations.delete') {
        expect(r.access).toBe('local-only');
      } else {
        expect(r.access).toBe('remote-allowed');
        expect(r.scope).not.toBeNull();
      }
      expect(r.sensitive).toBe(false);
    }
  });

  it('uses query for list/get and command for the rest', () => {
    for (const [path, m] of Object.entries(conversationsMeta)) {
      const isQuery = path === 'conversations.list' || path === 'conversations.get';
      expect(m.kind).toBe(isQuery ? 'query' : 'command');
    }
  });

  it('declares valid invalidation topics for the queries', () => {
    const list = resolveMeta(conversationsMeta['conversations.list']).topics({ limit: 50 });
    const get = resolveMeta(conversationsMeta['conversations.get']).topics({ id: CNV });
    expect(list).toEqual(['conversations']);
    expect(get).toEqual([`conversation:${CNV}`]);
    for (const t of [...list, ...get]) expect(isValidTopic(t)).toBe(true);
  });

  it('puts accessFor on update only', () => {
    for (const [path, m] of Object.entries(conversationsMeta))
      expect(resolveMeta(m).accessFor !== null).toBe(path === 'conversations.update');
  });
});

describe('conversations.update accessFor (L06 §3.2, L09 §3.2, AC 56)', () => {
  const stored: UpdateAccessRow = {
    effectiveMode: 'ask',
    inheritedMode: 'ask',
    modelConnectionId: PRV_A,
    inheritedModelConnectionId: PRV_A,
  };
  const call = (input: Record<string, unknown>, ...rest: [UpdateAccessRow | undefined] | []) =>
    updateAccessFor(
      UpdateInputSchema.parse({ id: CNV, ...input }),
      rest.length === 0 ? stored : rest[0],
      'device:dev_x',
    );

  it('is local-only when the mode is raised', () => {
    expect(call({ permissionMode: 'auto-edit' })).toBe('local-only');
    expect(call({ permissionMode: 'full-access' })).toBe('local-only');
  });

  it('stays remote-allowed when the mode is narrowed, kept or untouched', () => {
    expect(call({ permissionMode: 'plan' })).toBe('remote-allowed');
    expect(call({ permissionMode: 'ask' })).toBe('remote-allowed');
    expect(call({ pinned: true })).toBe('remote-allowed');
    expect(call({ pinned: true }, undefined)).toBe('remote-allowed');
  });

  it('compares a reset (null) against the inherited mode', () => {
    const row: UpdateAccessRow = { ...stored, effectiveMode: 'plan', inheritedMode: 'full-access' };
    expect(call({ permissionMode: null }, row)).toBe('local-only');
    const narrowing: UpdateAccessRow = {
      ...stored,
      effectiveMode: 'full-access',
      inheritedMode: 'ask',
    };
    expect(call({ permissionMode: null }, narrowing)).toBe('remote-allowed');
  });

  it('fails closed without a stored row', () => {
    expect(call({ permissionMode: 'plan' }, undefined)).toBe('local-only');
    expect(call({ modelId: `${PRV_A}:m` }, undefined)).toBe('remote-with-approval');
  });

  it('L04 §7: a model change to another connection needs approval; within the connection it applies', () => {
    expect(call({ modelId: `${PRV_B}:m` })).toBe('remote-with-approval');
    expect(call({ modelId: `${PRV_A}:m`, providerConnectionId: PRV_B })).toBe(
      'remote-with-approval',
    );
    expect(call({ providerConnectionId: PRV_B })).toBe('remote-with-approval');
    expect(call({ modelId: `${PRV_A}:other` })).toBe('remote-allowed');
    expect(call({ modelId: `${PRV_A}:other`, providerConnectionId: PRV_A })).toBe('remote-allowed');
    expect(call({ effort: 'high' })).toBe('remote-allowed');
    // A reset puts the lead agent's model in force: compared with the lead's connection.
    const override: UpdateAccessRow = { ...stored, modelConnectionId: PRV_B };
    expect(call({ modelId: null, providerConnectionId: null }, override)).toBe(
      'remote-with-approval',
    );
    expect(call({ modelId: null }, stored)).toBe('remote-allowed');
    // No known model in force (§5.9 cannot classify): counts as crossing.
    const unknown: UpdateAccessRow = { ...stored, modelConnectionId: null };
    expect(call({ modelId: `${PRV_A}:m` }, unknown)).toBe('remote-with-approval');
    // Raising the mode stays local-only whatever the model does.
    expect(call({ modelId: `${PRV_B}:m`, permissionMode: 'full-access' })).toBe('local-only');
  });
});

describe('conversations input limits', () => {
  it('list: limit 1–100, default 50, strict', () => {
    expect(ListInputSchema.parse({}).limit).toBe(50);
    expect(ListInputSchema.safeParse({ limit: 100 }).success).toBe(true);
    expect(ListInputSchema.safeParse({ limit: 101 }).success).toBe(false);
    expect(ListInputSchema.safeParse({ limit: 0 }).success).toBe(false);
    expect(ListInputSchema.safeParse({ includeHidden: true, status: 'archived' }).success).toBe(
      true,
    );
    expect(ListInputSchema.safeParse({ extra: 1 }).success).toBe(false);
  });

  it('create: 1–12 agents, title 1–120, kind enum, no M6/M10 fields', () => {
    const base = { kind: 'dm', agentIds: [AGT] };
    expect(CreateInputSchema.safeParse(base).success).toBe(true);
    expect(CreateInputSchema.safeParse({ ...base, kind: 'channel' }).success).toBe(true);
    expect(CreateInputSchema.safeParse({ ...base, agentIds: [] }).success).toBe(false);
    expect(CreateInputSchema.safeParse({ ...base, agentIds: Array(13).fill(AGT) }).success).toBe(
      false,
    );
    expect(CreateInputSchema.safeParse({ ...base, title: 'x'.repeat(121) }).success).toBe(false);
    expect(CreateInputSchema.safeParse({ ...base, title: '   ' }).success).toBe(false);
    expect(
      CreateInputSchema.safeParse({ ...base, worktreeId: 'wtr_01JH0000000000000000000000' })
        .success,
    ).toBe(false);
  });

  it('binds only coding sessions to a typed worktree', () => {
    const worktreeId = 'wtr_01JH0000000000000000000000';
    const base = { agentIds: [AGT], worktreeId, kind: 'session' };
    expect(CreateInputSchema.safeParse(base).success).toBe(true);
    expect(CreateInputSchema.safeParse({ ...base, kind: 'channel' }).success).toBe(false);
    expect(CreateInputSchema.safeParse({ ...base, worktreeId: CNV }).success).toBe(false);
  });
  it('create: accepts an idempotency key and rejects a malformed one', () => {
    const base = { kind: 'dm', agentIds: [AGT] };
    expect(
      CreateInputSchema.safeParse({ ...base, idempotencyKey: '01JH0000000000000000000000' })
        .success,
    ).toBe(true);
    expect(CreateInputSchema.safeParse({ ...base, idempotencyKey: 'nope' }).success).toBe(false);
  });

  it('update: needs a field, accepts null resets, enforces autoCompact range', () => {
    expect(UpdateInputSchema.safeParse({ id: CNV }).success).toBe(false);
    expect(UpdateInputSchema.safeParse({ id: CNV, pinned: true }).success).toBe(true);
    expect(UpdateInputSchema.safeParse({ id: CNV, tag: null }).success).toBe(true);
    expect(UpdateInputSchema.safeParse({ id: CNV, modelId: null, effort: null }).success).toBe(
      true,
    );
    expect(UpdateInputSchema.safeParse({ id: CNV, title: null }).success).toBe(false);
    expect(UpdateInputSchema.safeParse({ id: CNV, autoCompact: 0.9 }).success).toBe(true);
    expect(UpdateInputSchema.safeParse({ id: CNV, autoCompact: 0.99 }).success).toBe(false);
    expect(UpdateInputSchema.safeParse({ id: CNV, permissionMode: 'yolo' }).success).toBe(false);
    expect(UpdateInputSchema.safeParse({ id: CNV, hidden: true }).success).toBe(false);
  });

  it('markRead takes an optional message id; status commands take force', () => {
    expect(MarkReadInputSchema.safeParse({ id: CNV }).success).toBe(true);
    expect(MarkReadInputSchema.safeParse({ id: CNV, upToMessageId: MSG }).success).toBe(true);
    expect(MarkReadInputSchema.safeParse({ id: CNV, upToMessageId: CNV }).success).toBe(false);
    expect(StatusInputSchema.safeParse({ id: CNV, force: true }).success).toBe(true);
    expect(StatusInputSchema.safeParse({ id: CNV, force: 'yes' }).success).toBe(false);
  });
});
