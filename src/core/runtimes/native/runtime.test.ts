import { describe, expect, it } from 'vitest';
import { RuntimeEventSchema } from '@koda/contracts/entities/runtime';
import type { ModelStepInput, ModelStepPart, NativeStepEvent, RuntimeTurn } from '../ports';
import { KodaError } from '../../kernel';
import { createNativeRuntime } from './runtime';

/** The native runtime's mapping (L05 §3.2, §5.2) over a scripted step stream. */

function scripted(parts: ModelStepPart[], opts: { hangAfter?: number } = {}) {
  const inputs: ModelStepInput[] = [];
  return {
    inputs,
    stream(input: ModelStepInput): AsyncIterable<ModelStepPart> {
      inputs.push(input);
      return (async function* () {
        let n = 0;
        for (const part of parts) {
          if (opts.hangAfter !== undefined && n === opts.hangAfter) {
            await new Promise<void>((_resolve, reject) => {
              if (input.signal.aborted) reject(new Error('aborted'));
              input.signal.addEventListener('abort', () => reject(new Error('aborted')));
            });
          }
          n += 1;
          yield part;
        }
      })();
    },
  };
}

const TURN: RuntimeTurn = {
  runId: 'run_1',
  stepId: 'stp_1',
  signal: new AbortController().signal,
  model: { modelId: 'prv_1:m', slug: 'm', effort: 'medium', maxOutputTokens: 1_000 },
  request: { messages: [], tools: [], providerOptions: {} },
  attribution: { runId: 'run_1', stepId: 'stp_1' },
  idempotencyKey: 'run_1:stp_1:0:m:0',
  purpose: 'chat',
};

async function all(it: AsyncIterable<NativeStepEvent>) {
  const out: NativeStepEvent[] = [];
  for await (const e of it) out.push(e);
  return out;
}

const noOneShot = { oneShot: () => Promise.reject(new Error('unused')) };

describe('native runtime', () => {
  it('maps a step to the normalised events, usage per call', async () => {
    const steps = scripted([
      { type: 'reasoning-delta', text: 'hmm' },
      { type: 'text-delta', text: 'Hi' },
      { type: 'tool-call', toolCallId: 'c1', toolName: 'read_file', input: { path: 'a' } },
      {
        type: 'finish',
        finishReason: 'tool-calls',
        usage: { inputTokens: 3, outputTokens: 2 },
        costMicro: undefined,
        usageEventId: 'use_1',
      },
    ]);
    const runtime = createNativeRuntime({ steps, oneShot: noOneShot });
    const events = await all(runtime.step(TURN));
    expect(events.map((e) => e.type)).toEqual([
      'turn.started',
      'reasoning.delta',
      'text.delta',
      'tool.requested',
      'usage.reported',
      'usage.recorded',
      'turn.completed',
    ]);
    for (const e of events) if (e.type !== 'usage.recorded') RuntimeEventSchema.parse(e);
    expect(events.find((e) => e.type === 'usage.reported')).toMatchObject({
      reportKind: 'per-call',
      calls: 1,
      estimated: false,
      usage: { inputTokens: 3, outputTokens: 2 },
    });
    expect(steps.inputs[0]).toMatchObject({ effort: 'medium', maxOutputTokens: 1_000 });
  });

  it('turn() yields only contract events', async () => {
    const runtime = createNativeRuntime({
      steps: scripted([
        {
          type: 'finish',
          finishReason: 'stop',
          usage: null,
          costMicro: undefined,
          usageEventId: null,
        },
      ]),
      oneShot: noOneShot,
    });
    const events: string[] = [];
    for await (const e of runtime.turn(TURN)) events.push(e.type);
    expect(events).toEqual(['turn.started', 'usage.reported', 'turn.completed']);
  });

  it('interrupt cuts the step and completes the turn as interrupted', async () => {
    const steps = scripted(
      [
        { type: 'text-delta', text: 'a' },
        { type: 'text-delta', text: 'b' },
      ],
      {
        hangAfter: 1,
      },
    );
    const runtime = createNativeRuntime({ steps, oneShot: noOneShot });
    const seen: NativeStepEvent[] = [];
    for await (const e of runtime.step(TURN)) {
      seen.push(e);
      if (e.type === 'text.delta') runtime.interrupt('run_1', 'user');
    }
    expect(seen.at(-1)).toMatchObject({ type: 'turn.completed', stopReason: 'interrupted' });
  });

  it('capabilities: native steering, no compaction, full-access listed, every row mediated', () => {
    const runtime = createNativeRuntime({ steps: scripted([]), oneShot: noOneShot });
    const caps = runtime.capabilities();
    expect(caps).toMatchObject({ steer: 'native', compact: false, oneShot: true });
    expect(caps.permissionModes).toContain('full-access');
    expect(caps.enforcement.every((row) => row.level === 'M')).toBe(true);
    expect(runtime.compact('run_1')).toBe('unsupported');
  });

  it('a model event that breaks the contract fails the step', async () => {
    const runtime = createNativeRuntime({
      steps: scripted([{ type: 'tool-call', toolCallId: '', toolName: 'x', input: {} }]),
      oneShot: noOneShot,
    });
    await expect(all(runtime.step(TURN))).rejects.toMatchObject({ code: 'provider.bad_response' });
  });

  it('adv-m3 engine #5, #13: a failed call reports its ledger row and the reset instant, then throws', async () => {
    const steps = {
      stream(): AsyncIterable<ModelStepPart> {
        return (async function* () {
          yield { type: 'failed', usageEventId: 'use_9', retryAfterMs: 90_000 } as ModelStepPart;
          throw new KodaError('provider.rate_limited');
        })();
      },
    };
    const runtime = createNativeRuntime({ steps, oneShot: noOneShot, now: () => 1_000 });
    const events: NativeStepEvent[] = [];
    const failure = await (async () => {
      for await (const e of runtime.step(TURN)) events.push(e);
    })().catch((e: unknown) => e);
    expect(failure).toMatchObject({ code: 'provider.rate_limited' });
    expect(events.at(-1)).toEqual({ type: 'call.failed', usageEventId: 'use_9', resetAt: 91_000 });
    // `turn` (L05 §3.2's normalised events) never carries it.
    const turnEvents: string[] = [];
    await (async () => {
      for await (const e of runtime.turn(TURN)) turnEvents.push(e.type);
    })().catch(() => undefined);
    expect(turnEvents).not.toContain('call.failed');
  });
});
