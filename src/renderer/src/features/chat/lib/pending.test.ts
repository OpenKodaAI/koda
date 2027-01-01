import type { Message, MessageBlock } from '@/domain';
import { pendingRequests, withApprovals, type PendingApproval, type PendingBlock } from './pending';

const decision = (resolvedOptionId?: string): PendingBlock => ({
  type: 'decision',
  id: 'd',
  title: 'Ship?',
  options: [{ id: 'yes', label: 'Yes' }],
  resolvedOptionId,
});
const form = (submitted?: boolean): PendingBlock => ({
  type: 'form',
  id: 'f',
  title: 'Details',
  fields: [],
  submitLabel: 'Send',
  submitted,
});

const message = (id: string, blocks: MessageBlock[], extra: Partial<Message> = {}): Message => ({
  id,
  conversationId: 'c',
  author: { kind: 'agent', agentId: 'nova' },
  createdAt: new Date().toISOString(),
  blocks,
  ...extra,
});

describe('pendingRequests', () => {
  it('lists unanswered decisions and unsubmitted forms in order', () => {
    const result = pendingRequests([
      message('a', [{ type: 'text', markdown: 'hi' }, decision()]),
      message('b', [decision('yes'), form()]),
      message('c', [form(true)]),
    ]);
    expect(result.map((r) => r.key)).toEqual(['a:1', 'b:1']);
    expect(result[0]?.agentId).toBe('nova');
  });

  it('L15 AC 16: the Core closes only the affected MCP requests even on a device with an earlier clock', () => {
    const expiresAt = '2099-06-07T10:00:00.000Z';
    const closed = [
      { ...form(), id: 'eli_one', expiresAt, closedReason: 'expired' },
      { ...decision(), id: 'eli_two', expiresAt, closedReason: 'cancelled' },
    ] as const;
    const other = { ...form(), id: 'eli_three', expiresAt };
    const requests = pendingRequests([message('m', [...closed, other, decision()])]);
    expect(requests.map((r) => r.block.id)).toEqual(['eli_three', 'd']);
  });

  it('never offers an old decision or form as pending after a rewind', () => {
    const previous = message('old', [decision(), form()], { branch: 'rewound' });
    expect(pendingRequests([previous])).toEqual([]);
  });

  it('skips the message streaming text now, not one that waits for an answer', () => {
    const waiting = message('a', [decision()], { streaming: true });
    expect(pendingRequests([waiting], 'a')).toEqual([]);
    expect(pendingRequests([waiting]).map((r) => r.key)).toEqual(['a:0']);
  });
});

describe('withApprovals (L09 §5.8, L06 §5.11.1)', () => {
  const approval = (id: string, extra: Partial<PendingApproval> = {}): PendingApproval => ({
    id: id as PendingApproval['id'],
    kind: 'tool',
    toolName: 'write_file',
    target: 'notes.md',
    reasons: [],
    details: [],
    options: ['allow-once', 'always-allow', 'deny'],
    alwaysOffered: true,
    expiresAt: '2026-12-13T10:00:00.000Z',
    pending: true,
    answer: null,
    messageId: null,
    agentId: 'nova',
    ...extra,
  });
  const toBlock = (card: PendingApproval): PendingBlock => ({
    type: 'decision',
    id: card.id,
    title: card.toolName ?? '',
    options: card.options.map((option) => ({ id: option, label: option })),
  });
  const block = (id: string): MessageBlock => ({
    type: 'decision',
    id,
    title: 'Write?',
    options: [
      { id: 'allow-once', label: 'Allow once' },
      { id: 'always-allow', label: 'Always allow' },
    ],
  });

  it('keeps every block while the approvals are not read yet', () => {
    const requests = pendingRequests([message('a', [block('apr_1')])]);
    expect(withApprovals(requests, undefined, toBlock)).toBe(requests);
  });

  it('gives a block its approval and hides Always allow when it is not offered', () => {
    const requests = pendingRequests([message('a', [block('apr_1')])]);
    const [joined] = withApprovals(
      requests,
      [approval('apr_1', { alwaysOffered: false })],
      toBlock,
    );
    expect(joined?.approval?.expiresAt).toBe('2026-12-13T10:00:00.000Z');
    expect(joined?.block.type === 'decision' && joined.block.options.map((o) => o.id)).toEqual([
      'allow-once',
      'deny',
    ]);
  });

  it('shows a block the Core projected (message keys) as the approval card translated by toBlock', () => {
    const projected: MessageBlock = {
      type: 'decision',
      id: 'apr_1',
      title: 'pending.approval.tool',
      options: [{ id: 'allow-once', label: 'pending.option.allow-once' }],
    };
    const requests = pendingRequests([message('a', [projected])]);
    const [joined] = withApprovals(requests, [approval('apr_1')], toBlock);
    expect(joined?.block).toMatchObject({ type: 'decision', id: 'apr_1', title: 'write_file' });
    expect(joined?.block.type === 'decision' && joined.block.options[0]?.label).toBe('allow-once');
    expect(joined?.messageId).toBe('a');
  });

  it('drops a block whose approval is no longer pending', () => {
    const requests = pendingRequests([message('a', [block('apr_1')])]);
    expect(withApprovals(requests, [], toBlock)).toEqual([]);
  });

  it('builds a request for an approval the transcript does not show yet', () => {
    const [built] = withApprovals([], [approval('apr_9', { messageId: 'msg_1' })], toBlock);
    expect(built).toMatchObject({ key: 'apr_9', messageId: 'msg_1', agentId: 'nova' });
    expect(built?.block).toMatchObject({ type: 'decision', id: 'apr_9' });
  });

  it('leaves the agent decisions and forms alone', () => {
    const requests = pendingRequests([message('a', [decision(), form()])]);
    expect(withApprovals(requests, [], toBlock)).toHaveLength(2);
  });
});
