import { describe, expect, it } from 'vitest';
import type { Approval } from '@koda/contracts/entities/approval';
import type { RuleFields } from '@koda/contracts/entities/guardrails';
import type { MessageEntity } from '@koda/contracts/entities/message';
import type { SessionStreamItem } from '@koda/contracts/entities/session-events';
import type { StatusSnapshotEntity } from '@koda/contracts/entities/status';
import type { MessageRef } from '@koda/contracts/errors';
import { toApprovalCard } from './approvals';
import {
  applySessionItem,
  chatPhase,
  emptyTranscript,
  queuedRuns,
  toMessageView,
  toSlashCommandView,
} from './chat';
import { applyStatusItem, toAgentLiveView } from './status';
import { proposedRuleText } from './rule-text';
import { activityLine, toolCallView } from './tools';

const ses = 'ses_01JM0CK0000000000000000001' as const;
const cnv = 'cnv_01JM0CK0000000000000000001';
const msg = 'msg_01JM0CK0000000000000000001' as MessageEntity['id'];
const run = 'run_01JM0CK0000000000000000001';
const at = '2026-01-01T00:00:00.000Z';
const translate = (ref: MessageRef) =>
  ref.key === 'missing' ? '' : `${ref.key}${ref.params ? JSON.stringify(ref.params) : ''}`;

let seq = 0;
function event(type: string, payload: Record<string, unknown>, runId: string | null = run) {
  seq += 1;
  return {
    kind: 'event',
    sessionId: ses,
    seq,
    type,
    v: 1,
    at,
    runId,
    payload,
  } as SessionStreamItem;
}

const delta = (offset: number, text: string): SessionStreamItem => ({
  kind: 'delta',
  messageId: msg,
  blockIndex: 0,
  channel: 'text',
  offset,
  text,
  afterSeq: seq,
});

describe('chat view mapper (L06 §5.2, §9)', () => {
  const started = [
    event('run.state_changed', { runId: run, from: 'queued', to: 'running' }),
    event('message.created', { messageId: msg, author: { kind: 'agent', agentId: 'agt_x' } }),
    event('step.started', { stepIndex: 0 }),
  ];

  it('L08 AC 17: folds the rows of a work block, and shows no reasoning as text', () => {
    const row = { id: 'stp_1', kind: 'read', label: 'read_file', labelKey: 'tool.label.read' };
    const block = { type: 'work', status: 'running', durationSeconds: 0, calls: [] };
    const change = { messageId: msg, index: 0, durationSeconds: 3 };
    const state = [
      ...started,
      event('message.block_closed', { messageId: msg, index: 0, block }),
      { ...delta(0, 'a thought'), blockIndex: 1, channel: 'reasoning' } as SessionStreamItem,
      event('message.work_updated', {
        ...change,
        status: 'running',
        call: { ...row, status: 'running' },
      }),
      event('message.work_updated', {
        ...change,
        status: 'done',
        call: { ...row, status: 'done' },
      }),
    ].reduce(applySessionItem, emptyTranscript(cnv));
    expect(state.streaming).toEqual([]);
    const [message] = state.messages;
    expect(message && toMessageView(message, translate).blocks).toEqual([
      {
        type: 'work',
        status: 'done',
        durationSeconds: 3,
        calls: [{ ...row, status: 'done', label: 'tool.label.read{"tool":"read_file"}' }],
      },
    ]);
  });

  it('derives the chat phase: thinking, streaming, working, idle', () => {
    let state = started.reduce(applySessionItem, emptyTranscript(cnv));
    expect(chatPhase(state)).toBe('thinking');
    state = applySessionItem(
      state,
      event('message.block_snapshot', {
        messageId: msg,
        index: 0,
        block: { type: 'text', markdown: '' },
      }),
    );
    expect(chatPhase(state)).toBe('streaming');
    state = applySessionItem(state, event('tool.started', { callId: 'c1' }));
    expect(chatPhase(state)).toBe('working');
    state = applySessionItem(state, event('tool.finished', { callId: 'c1' }));
    state = applySessionItem(
      state,
      event('message.completed', { messageId: msg, status: 'complete' }),
    );
    state = applySessionItem(state, event('run.state_changed', { runId: run, to: 'completed' }));
    expect(chatPhase(state)).toBe('idle');
    expect(state.cursor).toEqual({ sessionId: ses, seq });
  });

  it('applies a delta at the end, trims an overlap and drops a gap (L06 §5.2 rule 5)', () => {
    let state = started.reduce(applySessionItem, emptyTranscript(cnv));
    state = applySessionItem(state, delta(0, 'Hel'));
    state = applySessionItem(state, delta(1, 'ello'));
    state = applySessionItem(state, delta(20, 'gap'));
    const block = state.messages[0]?.blocks[0];
    expect(block).toEqual({ type: 'text', markdown: 'Hello' });
  });

  it('L04 AC 42: a queued retry drops live and closed blocks after the earlier steps and restarts at offset zero', () => {
    const original = event('message.block_closed', {
      messageId: msg,
      index: 0,
      block: { type: 'text', markdown: 'earlier step' },
    });
    const closed = event('message.block_closed', {
      messageId: msg,
      index: 1,
      block: { type: 'text', markdown: 'failed' },
    });
    const failed: SessionStreamItem = {
      kind: 'delta',
      messageId: msg,
      blockIndex: 2,
      channel: 'text',
      offset: 0,
      text: 'partial',
      afterSeq: seq,
    };
    const discard = event('message.blocks_discarded', {
      messageId: msg,
      fromIndex: 1,
      reason: 'retry',
    });
    const state = [...started, original, closed, failed, discard, discard].reduce(
      applySessionItem,
      emptyTranscript(cnv),
    );
    expect(state.streaming).toEqual([]);
    expect(state.messages[0]?.blocks).toEqual([{ type: 'text', markdown: 'earlier step' }]);
    const retry = applySessionItem(state, {
      ...failed,
      blockIndex: 1,
      text: 'answer',
      afterSeq: seq,
    });
    expect(retry.messages[0]?.blocks).toEqual(
      ['earlier step', 'answer'].map((markdown) => ({ type: 'text', markdown })),
    );
    expect(retry.streaming).toEqual([msg + ':1']);
  });

  it('starts from a live snapshot and follows a session switch', () => {
    let state = applySessionItem(emptyTranscript(cnv), {
      kind: 'live.snapshot',
      asOf: { sessionId: ses, seq: 4 },
      runs: [
        {
          runId: run as `run_${string}`,
          conversationId: cnv as `cnv_${string}`,
          state: 'running',
          openStep: 'tool',
          streamingText: false,
          hasUnknownStep: false,
          request: null,
          activity: null,
          endedAt: null,
        },
      ],
      streaming: [],
    });
    expect(chatPhase(state)).toBe('working');
    state = applySessionItem(state, {
      kind: 'session.switched',
      fromSessionId: ses,
      toSessionId: 'ses_01JM0CK0000000000000000002',
      reason: 'clear',
    });
    expect(state.cursor).toEqual({ sessionId: 'ses_01JM0CK0000000000000000002', seq: 0 });
  });

  it('lists queued runs and strips the slash of commands', () => {
    const state = applySessionItem(emptyTranscript(cnv), event('run.queued', { runId: run }));
    expect(queuedRuns(state)).toEqual([run]);
    const command = toSlashCommandView({ id: 'clear', name: '/clear', description: 'x' });
    expect(command.name).toBe('clear');
  });
});

describe('live tool output (L08 §3.4, L06 §5.15, follow-up C)', () => {
  const stp = 'stp_01JM0CK0000000000000000001' as const;
  const out = (offset: number, text: string, stepId: string = stp): SessionStreamItem => ({
    kind: 'tool.output',
    sessionId: ses,
    runId: run as `run_${string}`,
    stepId: stepId as `stp_${string}`,
    offset,
    text,
  });
  const tail = (state: ReturnType<typeof emptyTranscript>, step: string = stp) =>
    state.liveOutput[step]?.tail;

  it('appends the output of a running step in order, keyed by its step id', () => {
    let state = emptyTranscript(cnv);
    state = applySessionItem(state, out(0, '$ ls\n'));
    state = applySessionItem(state, out(5, 'a.txt\n'));
    state = applySessionItem(state, out(0, 'other\n', 'stp_01JM0CK0000000000000000002'));
    expect(tail(state)).toBe('$ ls\na.txt\n');
    expect(tail(state, 'stp_01JM0CK0000000000000000002')).toBe('other\n');
  });

  it('drops what it already has and what it cannot place (offset rules)', () => {
    let state = applySessionItem(emptyTranscript(cnv), out(0, 'abc'));
    state = applySessionItem(state, out(0, 'abc'));
    state = applySessionItem(state, out(1, 'bcde'));
    state = applySessionItem(state, out(50, 'gap'));
    expect(tail(state)).toBe('abcde');
  });

  it('keeps only the tail of a long output', () => {
    const state = applySessionItem(emptyTranscript(cnv), out(0, 'x'.repeat(10_000)));
    expect(tail(state)?.length).toBeLessThanOrEqual(4_000);
    expect(state.liveOutput[stp]?.length).toBe(10_000);
  });

  it('drops the output when the tool finishes, and ignores a straggler after it', () => {
    let state = applySessionItem(emptyTranscript(cnv), out(0, 'abc'));
    state = applySessionItem(state, event('tool.finished', { stepId: stp, runId: run }));
    expect(state.liveOutput[stp]).toBeUndefined();
    state = applySessionItem(state, out(3, 'late'));
    expect(state.liveOutput[stp]).toBeUndefined();
  });

  it.each(['tool.failed', 'tool.denied', 'tool.cancelled'])('drops it on %s too', (type) => {
    let state = applySessionItem(emptyTranscript(cnv), out(0, 'abc'));
    state = applySessionItem(state, event(type, { stepId: stp, runId: run }));
    expect(state.liveOutput[stp]).toBeUndefined();
  });
});

describe('status view mapper (L22 §3; AGENTS.md rule 12)', () => {
  const full = {
    runningAgents: 1,
    needsYou: 0,
    todayTokens: 10,
    todayCostUsd: null,
    memoryBytes: null,
    sync: 'none',
  } as unknown as StatusSnapshotEntity;

  it('a patch overwrites whole fields; a full item replaces', () => {
    const one = applyStatusItem(undefined, { seq: 1, full });
    const two = applyStatusItem(one, { seq: 2, patch: { needsYou: 3 } });
    expect(two?.needsYou).toBe(3);
    expect(applyStatusItem(undefined, { seq: 3, patch: { needsYou: 1 } })).toBeUndefined();
  });

  it('maps an agents.live item to the live store entry', () => {
    const view = toAgentLiveView(
      {
        seq: 1,
        agentId: 'agt_01JM0CK0000000000000000001',
        mood: 'working',
        activity: { key: 'tool.activity.using', params: { tool: 'shell' } },
        workingCount: 1,
        contextUsage: null,
      },
      translate,
    );
    expect(view.mood).toBe('working');
    expect(view.activity).toBe('tool.activity.using{"tool":"shell"}');
    expect(activityLine(null, translate)).toBeNull();
    expect(activityLine({ key: 'missing' }, translate)).toBeNull();
  });
});

describe('tool and approval view mappers (L08 §9, L09 §5.8)', () => {
  it('labels a tool row from its key, else keeps its label', () => {
    const row = { id: 'c1', kind: 'run', label: 'shell', status: 'running' } as const;
    expect(toolCallView({ ...row, labelKey: 'tool.label.shell' }, translate).label).toBe(
      'tool.label.shell{"tool":"shell"}',
    );
    expect(toolCallView(row, translate).label).toBe('shell');
  });

  it.each([
    ['mcp__koda__create_agent', 'koda · create agent'],
    ['cli:codex:mcp__my-docs__find_page', 'my docs · find page'],
    ['cli:claude-cli:TaskOutput', 'TaskOutput'],
    ['shell', 'shell'],
    ['mcp__', 'mcp__'],
  ])('L08 §9.2, R5855: %s reads as "%s"', (tool, title) => {
    const named = (ref: MessageRef) => String(ref.params?.['tool'] ?? ref.params?.['toolName']);
    const row = { id: 'c1', kind: 'tool', label: tool, status: 'done' } as const;
    expect(toolCallView({ ...row, labelKey: 'tool.label.used' }, named).label).toBe(title);
    expect(activityLine({ key: 'agent.activity.tool', params: { tool } }, named)).toBe(title);
    expect(
      proposedRuleText({ matcher: { kind: 'tool' }, toolName: tool } as RuleFields, (ref) =>
        ref.params?.['rule'] ? String(ref.params['rule']) : named(ref),
      ),
    ).toBe(title);
  });

  it('L08 AC 17: a failed row shows the text of its code, and other output stays', () => {
    const row = { id: 'c1', kind: 'run', label: 'shell', labelKey: 'tool.label.ran' } as const;
    const shown = (status: 'done' | 'failed', output: string) =>
      toolCallView({ ...row, status, output }, (ref) => `text of ${ref.key}`).output;
    expect(shown('failed', 'guardrail.denied')).toBe('text of guardrail.denied');
    expect(shown('failed', 'No such file')).toBe('No such file');
    expect(shown('done', 'guardrail.denied')).toBe('guardrail.denied');
  });

  it('L23 §5.5, §5.11: a fill and the start of a session of the screen say what they are', () => {
    const of = (toolName: string, labelKey: string, value: string) =>
      toApprovalCard(
        {
          ...{ id: 'apr_01JM0CK0000000000000000001', kind: 'tool', toolName, target: null },
          ...{ reasonCodes: [], options: ['allow-once', 'deny'], state: 'pending' },
          details: { rows: [{ labelKey, value }] },
        } as unknown as Approval,
        translate,
      );
    expect(of('browser_fill_secret', 'guardrails.detail.host', 'mac-mini')).toMatchObject({
      about: 'fill',
      details: [{ label: 'guardrails.detail.host', value: 'mac-mini' }],
    });
    const start = 'computer.desktop.start_warning_host';
    expect(of('computer', start, 'true')).toMatchObject({
      about: 'screen',
      details: [{ label: start, value: '' }],
    });
    // A click on a page is a tool like any other.
    expect(of('computer', 'computer.approval.action', 'click')).not.toHaveProperty('about');
  });

  it('hides always-allow unless offered and translates reasons', () => {
    const approval = {
      id: 'apr_01JM0CK0000000000000000001',
      kind: 'tool',
      toolName: 'write_file',
      target: 'notes.md',
      reasonCodes: ['mode_ask'],
      details: { rows: [{ labelKey: 'approvals.detail.target', value: 'notes.md' }] },
      options: ['allow-once', 'always-allow', 'deny'],
      alwaysOffered: false,
      expiresAt: null,
      state: 'pending',
      answer: null,
    } as unknown as Approval;
    const card = toApprovalCard(approval, translate);
    expect(card.options).toEqual(['allow-once', 'deny']);
    expect(card.reasons).toEqual(['guardrails.reason.mode_ask']);
    expect(card.details[0]?.value).toBe('notes.md');
    expect(card.pending).toBe(true);
    const proposed = {
      ...approval,
      kind: 'skill.write' as const,
      skillId: 'skl_01JM0CK0000000000000000001',
    };
    expect(toApprovalCard(proposed, translate)).toMatchObject({ skillId: proposed.skillId });
    expect(toApprovalCard({ ...proposed, state: 'cancelled' }, translate)).not.toHaveProperty(
      'skillId',
    );
    const resolved = toApprovalCard(
      {
        ...approval,
        kind: 'memory.write',
        state: 'answered',
        details: { ...approval.details, warning: 'memory.pin_limit' },
      },
      translate,
    );
    expect(resolved.details.at(-1)).toEqual({
      label: 'approval.memory.result',
      value: 'approval.memory.pinLimit',
    });
  });
});

it('L14 §9: a deletion removes every attachment and its blob reference from the row', () => {
  const created = applySessionItem(
    emptyTranscript(cnv),
    event('message.created', { messageId: msg, author: { kind: 'user' } }),
  );
  const before = {
    ...created,
    messages: created.messages.map((row) => ({
      ...row,
      attachments: [{ name: 'gone.txt', mime: 'text/plain', sizeBytes: 2 }],
    })),
  };
  const after = applySessionItem(before, event('message.deleted', { messageId: msg }));
  expect(after.messages[0]?.status).toBe('deleted');
  expect(after.messages[0]?.attachments).toBeUndefined();
});
