import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  answerEntry,
  flushHeldAnswers,
  holdAnswer,
  resetAnswers,
  setAnswerDropSink,
} from '@/shared/lib/deferred-answers';
import { usePendingRequests } from './use-pending-requests';

const api = vi.hoisted(() => ({
  read: vi.fn(),
  listing: { items: [] as unknown[], nextCursor: null as string | null },
  sessionId: 'ses_live',
  approvalId: 'apr_live',
  targetStatus: 'active',
}));

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('../chat-context', () => ({ useChat: () => ({ conversation: { id: 'chat' } }) }));
vi.mock('@/services', () => ({
  readQuery: api.read,
  useDataLayer: () => ({ target: 'web' }),
  useQuery: (path: string) => {
    if (path === 'approvals.list') return { data: api.listing, refetching: false };
    if (path === 'guardrails.state')
      return { data: { sandbox: [{ target: 'local', status: api.targetStatus }] } };
    return {};
  },
  toApprovalCard: (item: { details: { rows: unknown[] } }) => ({
    ...item,
    details: item.details.rows,
  }),
  legacyEntityId: (id: string) => id,
}));
vi.mock('../model', async () => {
  const pending = await import('../../lib/pending');
  const { approvalBlock } = await import('../../lib/approval-block');
  const messages = [
    {
      id: 'msg_live',
      author: { kind: 'agent', agentId: 'ada' },
      blocks: [
        {
          type: 'decision',
          id: api.approvalId,
          title: 'Keep?',
          options: [{ id: 'deny', label: 'Deny' }],
        },
      ],
    },
  ];
  return {
    ...pending,
    approvalBlock,
    useChatStore: (select: (state: unknown) => unknown) =>
      select({
        chats: { chat: { messages, transcript: { cursor: { sessionId: api.sessionId } } } },
      }),
  };
});

const send = vi.fn(async () => true);
const notice = vi.fn();
const hold = () => holdAnswer(api.approvalId, { optionId: 'deny' }, send);

beforeEach(() => {
  api.listing = { items: [], nextCursor: null };
  api.sessionId = 'ses_live';
  api.targetStatus = 'active';
  api.read.mockReset();
  send.mockClear();
  notice.mockClear();
  setAnswerDropSink(notice);
});
afterEach(() => {
  resetAnswers();
  setAnswerDropSink(undefined);
});

describe('a live answer and the approval list (L06 §5.11.1)', () => {
  it.each([
    ['active', true, 'execute', 1],
    ['active', false, 'execute', 0],
    ['unavailable', true, 'execute', 1],
    ['unsandboxed', false, 'execute', 1],
    ['unsandboxed', false, 'read', 0],
  ] as const)(
    'L09 §5.10: target %s, CLI warning %s, class %s yields %i sandbox rows',
    (status, flag, cls, count) => {
      api.targetStatus = status;
      api.listing.items = [
        {
          id: api.approvalId,
          kind: 'tool',
          state: 'pending',
          options: ['deny'],
          expiresAt: null,
          classes: [cls],
          reasons: [],
          details: { rows: [], ...(flag ? { noSandbox: true } : {}) },
        },
      ];
      const { result } = renderHook(usePendingRequests);
      const shown = result.current[0]?.approval?.details;
      expect(shown?.map((row) => row.label)).toEqual(count === 1 ? ['pending.noSandbox'] : []);
    },
  );

  it('keeps Undo when a transcript block precedes the pending list', async () => {
    api.read.mockResolvedValue({
      id: api.approvalId,
      state: 'pending',
      options: ['deny'],
      expiresAt: null,
    });
    const view = renderHook(usePendingRequests);
    await act(async () => hold());
    expect(answerEntry(api.approvalId)?.phase).toBe('held');
    expect(view.result.current.map((r) => r.block.id)).toContain(api.approvalId);
    expect(notice).not.toHaveBeenCalled();
    await act(async () => {
      await flushHeldAnswers();
    });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('does not discard a choice when a page or session omits the request and the detail read fails', async () => {
    api.listing.nextCursor = 'more';
    api.sessionId = 'ses_other';
    api.read.mockRejectedValue(new Error('offline'));
    renderHook(usePendingRequests);
    await act(async () => hold());
    expect(answerEntry(api.approvalId)?.phase).toBe('held');
    expect(notice).not.toHaveBeenCalled();
  });

  it('drops only a proven closure and tells the person once', async () => {
    api.read.mockResolvedValue({ id: api.approvalId, state: 'cancelled' });
    renderHook(usePendingRequests);
    await act(async () => hold());
    expect(api.read).toHaveBeenCalledWith('approvals.get', { approvalId: api.approvalId });
    expect(answerEntry(api.approvalId)).toBeUndefined();
    expect(notice).toHaveBeenCalledTimes(1);
    await flushHeldAnswers();
    expect(send).not.toHaveBeenCalled();
  });
});
