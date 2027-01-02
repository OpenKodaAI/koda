import type { MessageBlock } from '../views/chat';
import { describe, expect, it } from 'vitest';
import { ApprovalKindSchema, APPROVAL_KINDS } from './approval';
import { ReasonCodeSchema } from './guardrails';
import { MessageBlockSchema, MESSAGE_BLOCK_TYPES } from './message-blocks';
import { foldWork } from '../work-rows';
import { MessageSchema } from './message';
import { ENFORCEMENT_MATRIX, RuntimeEventSchema } from './runtime';
import { HOLD_REASONS, RUN_NON_TERMINAL_STATES, RUN_TERMINAL_STATES } from './session';
import {
  SESSION_EVENT_PAYLOADS,
  SESSION_EVENT_TYPES,
  SessionStreamItemSchema,
} from './session-events';
import { ContextUsageSchema, SlashCommandSchema } from './context';
import { NEEDS_YOU_REASONS } from './inbox';

const MSG = 'msg_01JM0CK0000000000000000001';
const CNV = 'cnv_01JM0CK0000000000000000002';
const SES = 'ses_01JM0CK0000000000000000003';

describe('M3 entities (m3-work-breakdown §2.1)', () => {
  it('L15 AC 16: unfinished requests retain only the closure reason in a transcript', () => {
    const base = { id: 'eli_one', title: 'mcp.elicitation.title' };
    for (const open of [
      { ...base, type: 'form', fields: [], submitLabel: 'mcp.elicitation.submit' },
      { ...base, type: 'decision', options: [{ id: 'decline', label: 'mcp.elicitation.decline' }] },
    ]) {
      expect(MessageBlockSchema.parse(open)).toEqual(open);
      for (const closedReason of ['expired', 'cancelled']) {
        const closed = { ...open, closedReason };
        expect(MessageBlockSchema.parse(closed)).toEqual(closed);
      }
      expect(MessageBlockSchema.safeParse({ ...open, closedReason: 'accept' }).success).toBe(false);
    }
  });

  it('declares the 30 message block types of views/chat.ts', () => {
    expect(MESSAGE_BLOCK_TYPES).toHaveLength(31);
    expect(new Set(MESSAGE_BLOCK_TYPES).size).toBe(31);
  });

  it('accepts data: and koda-blob:// image sources and refuses a remote URL', () => {
    const images = (src: string) =>
      MessageBlockSchema.safeParse({
        type: 'images',
        images: [{ id: 'i1', src, alt: '', width: 1, height: 1 }],
      }).success;
    expect(images('data:image/png;base64,AAAA')).toBe(true);
    expect(images('koda-blob://blb_01JM0CK0000000000000000004')).toBe(true);
    expect(images('https://example.com/x.png')).toBe(false);
  });

  it('L07 AC 20: supports the complete skill slug length in slash commands', () => {
    const command = { id: 'skill', description: 'An available skill', name: '/' + '9'.repeat(48) };
    expect(SlashCommandSchema.parse(command)).toEqual(command);
    for (const name of [command.name + 'a', '/a/b', '/ 9', '/-cmd', '/9-', '/9--cmd'])
      expect(SlashCommandSchema.safeParse({ ...command, name }).success).toBe(false);
  });

  it('retains the local speech reference on both audio block shapes', () => {
    const blobId = 'blb_' + 'a'.repeat(64);
    const block = {
      type: 'audio',
      title: 'Speech',
      durationSeconds: 1,
      waveform: [0],
      blobId,
      src: 'koda-blob://' + blobId,
    } satisfies MessageBlock;
    expect(MessageBlockSchema.parse(block)).toEqual(block);
    expect(
      MessageBlockSchema.safeParse({ ...block, src: 'https://example.org/voice' }).success,
    ).toBe(false);
  });

  it('accepts a secret form field (L08 §9.3)', () => {
    const block = MessageBlockSchema.parse({
      type: 'form',
      id: 'frm_1',
      title: 'Key',
      submitLabel: 'Save',
      fields: [{ id: 'k', kind: 'secret', label: 'API key' }],
    });
    expect(block.type).toBe('form');
  });

  it('parses a stored message with status, version and branch', () => {
    const message = MessageSchema.parse({
      id: MSG,
      conversationId: CNV,
      author: { kind: 'user' },
      createdAt: '2026-12-21T00:00:00.000Z',
      blocks: [{ type: 'text', markdown: 'hi' }],
      status: 'complete',
      versionOf: MSG,
      branch: 'current',
    });
    expect(message.status).toBe('complete');
  });

  it('has 7 non-terminal and 3 terminal run states and the 14 hold reasons with home', () => {
    expect(RUN_NON_TERMINAL_STATES).toHaveLength(7);
    expect(RUN_TERMINAL_STATES).toHaveLength(3);
    expect(HOLD_REASONS).toHaveLength(14);
    expect(HOLD_REASONS).toContain('home');
  });

  it('L04 §5.10: a retry discards only the unfinished suffix of a message', () => {
    const schema = SESSION_EVENT_PAYLOADS['message.blocks_discarded'];
    expect(SESSION_EVENT_TYPES).toContain('message.blocks_discarded');
    const payload = { messageId: MSG, fromIndex: 1, reason: 'retry' };
    expect(schema.parse(payload)).toEqual(payload);
    for (const fromIndex of [-1, 0.2, '0', null]) {
      expect(schema.safeParse({ ...payload, fromIndex }).success).toBe(false);
    }
    expect(schema.safeParse({ ...payload, fromIndex: 0 }).success).toBe(true);
    expect(schema.safeParse({ ...payload, reason: 'unknown' }).success).toBe(false);
    expect(schema.safeParse({ ...payload, messageId: SES }).success).toBe(false);
  });

  it('L06 §3.4: a step changes one row of its work block, and both readers fold it the same way', () => {
    const schema = SESSION_EVENT_PAYLOADS['message.work_updated'];
    const row = (id: string, status = 'running') => ({ id, kind: 'read', label: 'x', status });
    const change = { messageId: MSG, index: 0, status: 'running', durationSeconds: 1 };
    expect(schema.parse({ ...change, call: row('a') })).toEqual({ ...change, call: row('a') });
    expect(schema.safeParse({ ...change, call: { ...row('a'), status: 'denied' } }).success).toBe(
      false,
    );
    const block = MessageBlockSchema.parse({ type: 'work', ...change, calls: [row('a')] });
    const fold = (...changes: object[]) =>
      changes.reduce(
        (to: typeof block, next) => foldWork(to, schema.parse({ ...change, ...next })),
        block,
      );
    expect(fold({ call: row('a', 'done') })).toMatchObject({ calls: [row('a', 'done')] });
    expect(fold({ call: row('b') }, { removed: 'a' })).toMatchObject({ calls: [row('b')] });
    expect(fold({ call: row('b') }, { call: row('c'), removed: 'a' })).toMatchObject({
      calls: [row('c'), row('b')],
    });
    expect(fold({ status: 'done', durationSeconds: 7 })).toMatchObject({
      status: 'done',
      durationSeconds: 7,
      calls: [row('a')],
    });
    const full = fold(...Array.from({ length: 600 }, (_, n) => ({ call: row(String(n)) })));
    expect(full.type === 'work' && full.calls.length).toBe(500);
    const text = { type: 'text' as const, markdown: 'x' };
    expect(foldWork(text, schema.parse({ ...change, call: row('a') }))).toBe(text);
  });

  it('L06 §3.4 preserves a queued slash target without copying arguments or accepting an invalid version', () => {
    const schema = SESSION_EVENT_PAYLOADS['run.queued'];
    const queued = { runId: 'run_01JM0CK0000000000000000004', trigger: 'user', queueOrd: 1 };
    expect(schema.parse(queued)).toEqual(queued);
    const skill = { kind: 'skill', id: 'skl_builtin_koda-guide', version: 1 };
    for (const directive of [skill, { kind: 'remember' }]) {
      expect(schema.parse({ ...queued, directive: { ...directive, args: 'private' } })).toEqual({
        ...queued,
        directive,
      });
    }
    for (const directive of [
      { ...skill, version: 0 },
      { ...skill, version: 1.5 },
      { ...skill, id: SES },
      { kind: 'skill' },
      { kind: 'tool' },
    ]) {
      expect(schema.safeParse({ ...queued, directive }).success).toBe(false);
    }
  });

  it('gives every session event type a payload schema and streams the nine item kinds', () => {
    expect(SESSION_EVENT_TYPES.length).toBe(Object.keys(SESSION_EVENT_PAYLOADS).length);
    const kinds = SessionStreamItemSchema.options.map((o) => o.shape.kind.value);
    expect(kinds.sort()).toEqual(
      [
        'delta',
        'event',
        'heartbeat',
        'lagged',
        'live.snapshot',
        'resync',
        'session.pending',
        'session.switched',
        'tool.output',
      ].sort(),
    );
    const delta = SessionStreamItemSchema.parse({
      kind: 'delta',
      messageId: MSG,
      blockIndex: 0,
      channel: 'text',
      offset: 0,
      text: 'he',
      afterSeq: 3,
    });
    expect(delta.kind).toBe('delta');
    const output = SessionStreamItemSchema.safeParse({
      kind: 'tool.output',
      sessionId: SES,
      runId: 'run_01JM0CK0000000000000000004',
      stepId: 'stp_01JM0CK0000000000000000005',
      offset: 0,
      text: 'building…\n',
    });
    expect(output.success).toBe(true);
    expect(
      SessionStreamItemSchema.safeParse({ kind: 'lagged', resumeAfter: { sessionId: SES, seq: 2 } })
        .success,
    ).toBe(true);
  });

  it('declares the 18 runtime events and a native column that mediates every row', () => {
    expect(RuntimeEventSchema.options).toHaveLength(18);
    const native = ENFORCEMENT_MATRIX.native ?? [];
    expect(native.length).toBe(12);
    expect(native.every((row) => row.level === 'M')).toBe(true);
  });

  it('has the 10 approval kinds, the reason-code families and the 12 needs-you reasons', () => {
    expect(APPROVAL_KINDS).toHaveLength(10);
    expect(ApprovalKindSchema.safeParse('remote_call').success).toBe(true);
    expect(ReasonCodeSchema.safeParse('flag_send').success).toBe(true);
    expect(ReasonCodeSchema.safeParse('mode_auto-edit').success).toBe(true);
    expect(ReasonCodeSchema.safeParse('made_up').success).toBe(false);
    expect(NEEDS_YOU_REASONS).toHaveLength(12);
  });

  it('parses a context usage the renderer can show', () => {
    const usage = ContextUsageSchema.parse({
      limitTokens: 200_000,
      autoCompactAt: 'auto',
      bufferTokens: 20_000,
      categories: [{ id: 'messages', tokens: 10 }],
    });
    expect(usage.limitTokens).toBe(200_000);
  });
});

it.each([
  { type: 'form', id: 'frm_1', title: 'Input', fields: [], submitLabel: 'Send' },
  { type: 'decision', id: 'dec_1', title: 'Choice', options: [] },
])('L08 AC 15: the $type block preserves the server deadline across the boundary', (block) => {
  for (const expiresAt of ['2027-01-01T00:00:00.000Z', null]) {
    expect(MessageBlockSchema.parse({ ...block, expiresAt })).toEqual({ ...block, expiresAt });
  }
  expect(MessageBlockSchema.parse(block)).toEqual(block);
  expect(MessageBlockSchema.safeParse({ ...block, expiresAt: 'tomorrow' }).success).toBe(false);
});

it('preserves pending and resolved memory cards and rejects unknown states', () => {
  const card = {
    type: 'memory',
    text: 'Title',
    memoryId: 'memory',
    status: 'saved',
    warning: 'memory.pin_limit',
  };
  expect(MessageBlockSchema.parse(card)).toEqual(card);
  expect(MessageBlockSchema.safeParse({ ...card, status: 'unknown' }).success).toBe(false);
  expect(MessageBlockSchema.parse({ type: 'memory', text: 'Title' })).toEqual({
    type: 'memory',
    text: 'Title',
  });
});

it('L06 AC 61: the event decoder preserves archive provenance without changing existing copies', () => {
  const schema = SESSION_EVENT_PAYLOADS['message.created'];
  const prior = { messageId: MSG, ord: 1, author: { kind: 'user' }, blocks: [], copiedFromId: MSG };
  expect(schema.parse(prior)).toEqual(prior);
  const archived = { ...prior, imported: true };
  expect(schema.parse(archived)).toEqual(archived);
  expect(schema.safeParse({ ...prior, imported: false }).success).toBe(false);
});

it('L15 AC 18: bounds the optional connection policy on paired MCP frames', () => {
  const block: MessageBlock = {
    type: 'mcp-app',
    serverId: 'mcp_01JM0CK0000000000000000001',
    resourceUri: 'ui://panel',
    frameBlobId: 'blb_' + '0'.repeat(64),
  };
  expect(MessageBlockSchema.parse(block)).toEqual(block);
  const connectDomains = ['https://panel.test'];
  expect(MessageBlockSchema.parse({ ...block, connectDomains })).toEqual({
    ...block,
    connectDomains,
  });
  expect(
    MessageBlockSchema.safeParse({ ...block, connectDomains: Array(65).fill(connectDomains[0]) })
      .success,
  ).toBe(false);
});
