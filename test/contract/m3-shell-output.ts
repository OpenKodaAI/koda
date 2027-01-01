import { expect, vi } from 'vitest';
import { RUN_TERMINAL_STATES } from '@koda/contracts/entities/session';
import type { KodaClient } from '@koda/contracts/rpc';
import {
  SESSION_EVENT_PAYLOADS,
  type SessionStreamItem,
} from '@koda/contracts/entities/session-events';
import { RUN_FIXTURES } from '../fixtures/runs';

// The startup probe runs asynchronously. An unavailable sandbox without a reason is
// still starting and must never authorize the fallback.
export function waitForLocalSandbox(client: KodaClient, timeout: number) {
  return vi.waitUntil(
    async () => {
      const row = (await client.guardrails.state({})).sandbox.find(
        (item) => item.target === 'local',
      );
      return row?.status === 'unavailable' && !row.reasonKey ? undefined : row;
    },
    { timeout },
  );
}

/** L06 §3.3 and L08 §3.4. The terminal run event bounds the live frames of this call. */
export async function shellAttempt(
  client: KodaClient,
  connectionId: string,
  conversationId: `cnv_${string}`,
  idempotencyKey: string,
  deadline: AbortSignal,
) {
  const loaded = await client.test.fakeModel.load({
    connectionId,
    script: RUN_FIXTURES.shellCall,
  });
  expect(loaded.value.turns).toBe(2);
  const controller = new AbortController();
  const frames: SessionStreamItem[] = [];
  try {
    const signal = AbortSignal.any([controller.signal, deadline]);
    const stream = await client.sessions.events({ conversationId }, { signal });
    // The stream is lazy. A missed live output item is never part of a replay.
    expect((await stream.next()).value).toMatchObject({ kind: 'live.snapshot' });
    const {
      value: { runId },
    } = await client.sessions.send({
      conversationId,
      text: 'run it',
      uploadIds: [],
      delivery: 'queue',
      idempotencyKey,
    });
    for await (const item of stream) {
      frames.push(item);
      if (item.kind !== 'event') continue;
      if (item.type === 'approval.requested') {
        const { approvalId } = SESSION_EVENT_PAYLOADS[item.type].parse(item.payload);
        const approval = await client.approvals.get({ approvalId });
        expect(approval).toMatchObject({
          runId,
          kind: 'tool',
          toolName: 'shell',
          target: 'echo hi',
        });
        await client.approvals.answer({ approvalId, answer: 'allow-once' });
      }
      if (
        item.type === 'run.state_changed' &&
        item.runId === runId &&
        RUN_TERMINAL_STATES.some((state) => state === item.payload.to)
      )
        break;
    }
    expect(frames.at(-1)).toMatchObject({
      kind: 'event',
      runId,
      type: 'run.state_changed',
      payload: { to: 'completed' },
    });
    const run = await client.runs.get({ id: runId });
    const step = run.steps.find((row) => row.toolName === 'shell');
    if (!step) throw new Error('expected a shell tool step');
    const call = await client.toolCalls.get({ stepId: step.id });
    return { call, frames, runId, sessionId: run.sessionId };
  } finally {
    controller.abort();
  }
}

type ShellAttempt = Awaited<ReturnType<typeof shellAttempt>>;

export function expectBlockedShell({ call, frames, runId, sessionId }: ShellAttempt) {
  expect(call).toMatchObject({
    status: 'denied',
    errorCode: 'guardrail.denied',
    decisionReason: 'sandbox_unavailable',
  });
  expect(frames).toContainEqual(
    expect.objectContaining({
      kind: 'event',
      type: 'tool.denied',
      runId,
      sessionId,
      payload: expect.objectContaining({
        stepId: call.stepId,
        reasonCodes: expect.arrayContaining(['sandbox_unavailable']),
      }),
    }),
  );
  expect(
    frames.some(
      (item) =>
        item.kind === 'tool.output' ||
        (item.kind === 'event' &&
          (item.type === 'tool.started' || item.type === 'approval.requested')),
    ),
  ).toBe(false);
}

export function expectLiveOutput({ call, frames, runId, sessionId }: ShellAttempt) {
  expect(call).toMatchObject({ status: 'done', exitCode: 0 });
  const stepId = call.stepId;
  const indexOf = (type: 'tool.started' | 'tool.finished') =>
    frames.findIndex(
      (item) => item.kind === 'event' && item.type === type && item.payload.stepId === stepId,
    );
  const started = indexOf('tool.started');
  const finished = indexOf('tool.finished');
  expect(started).toBeGreaterThanOrEqual(0);
  expect(finished).toBeGreaterThan(started);
  let text = '';
  for (const [index, item] of frames.entries()) {
    if (item.kind !== 'tool.output') continue;
    expect(index).toBeGreaterThan(started);
    expect(index).toBeLessThan(finished);
    expect(item).toMatchObject({ runId, sessionId, stepId, offset: text.length });
    text += item.text;
  }
  expect(text).toContain('hi');
}
