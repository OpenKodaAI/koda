import { describe, expect, it } from 'vitest';
import { SessionViewSchema } from '../entities/session';
import { RewindInputSchema } from './sessions';
import { rewindAccessFor } from './sessions-meta';

/**
 * L06 AC 56 (access half): `sessions.rewind` with `files: 'restore'` needs an approval from a
 * device (`remote-with-approval`, refused until device approvals land at M10, Q7); with
 * `files: 'keep'` a device may call it. The `conversations.update` widening half is covered by
 * `routes/conversations.test.ts` (L06 AC 31).
 */
describe('sessions.rewind access (L06 AC 56)', () => {
  const access = (files: 'restore' | 'keep') =>
    (rewindAccessFor as (input: unknown, stored: unknown, principal: unknown) => string)(
      { conversationId: 'cnv_x', toMessageId: 'msg_x', files },
      undefined,
      'device:dev_x',
    );

  it('L06 AC 28: distinguish inherited history from the last active session', () => {
    const id = '01JABCDEFGHJKMNPQRSTVWXYZ';
    const session = {
      id: 'ses_' + id + '1',
      conversationId: 'cnv_' + id + '2',
      reason: 'rewind',
      seed: 'inherit',
      status: 'active',
      createdAt: '2026-12-01T00:00:00.000Z',
      closedAt: null,
      messageCount: 0,
      syncState: null,
      notEnforced: [],
    };
    expect(SessionViewSchema.parse(session)).toEqual(session);
    const links = {
      ...session,
      parentSessionId: 'ses_' + id + '3',
      predecessorSessionId: 'ses_' + id + '4',
    };
    expect(SessionViewSchema.parse(links)).toEqual(links);
    expect(
      SessionViewSchema.safeParse({ ...links, parentSessionId: session.conversationId }).success,
    ).toBe(false);
  });

  it('L06 AC 22: a forced restore can name the exact conflict set the person reviewed', () => {
    const id = '01JABCDEFGHJKMNPQRSTVWXYZ0';
    const input = {
      conversationId: 'cnv_' + id,
      toMessageId: 'msg_' + id,
      files: 'restore',
      force: true,
    };
    expect(RewindInputSchema.parse(input)).toEqual(input);
    const expectedConflictDigest = 'a'.repeat(64);
    const bound = { ...input, expectedConflictDigest };
    expect(RewindInputSchema.parse(bound)).toEqual(bound);
    for (const digest of ['a'.repeat(63), 'g'.repeat(64), 'a'.repeat(65), null])
      expect(
        RewindInputSchema.safeParse({ ...input, expectedConflictDigest: digest }).success,
      ).toBe(false);
  });

  it('L06 AC 56: restore needs an approval from a device; keep does not', () => {
    expect(access('restore')).toBe('remote-with-approval');
    expect(access('keep')).toBe('remote-allowed');
  });
});
