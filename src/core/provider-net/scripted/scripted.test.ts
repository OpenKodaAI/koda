import { describe, expect, it } from 'vitest';
import type { UsageEventInput } from '@koda/contracts/entities/usage';
import { loadFakeScript } from '../../../../test/fake-model';
import { RUN_FIXTURES } from '../../../../test/fixtures/runs';
import { FakeClock } from '../../kernel';
import type { ModelTarget } from '../ports';
import { createStepStream, type StepStreamInput, type StepStreamPart } from '../stream-step';
import { PROFILE, connection } from '../testing';
import { createScriptedModels, SCRIPTED_MODEL_SENTINEL } from './registry';
import { ScriptedScriptSchema } from './schema';

/**
 * R125: the Core's scripted player reads the fake model's JSON scripts (L28 §5.2) and streams them
 * through provider-net's step stream as a vendor would.
 */

const conn = connection('ollama');
const CONNECTION = conn.id ?? 'prv_x';
const TARGET: ModelTarget = {
  modelId: `${CONNECTION}:fake-model`,
  slug: 'fake-model',
  profile: { ...PROFILE, slug: 'fake-model' },
  connection: conn,
  credential: null,
  source: 'api',
};

function harness(script: unknown) {
  const clock = new FakeClock(1_000);
  const scripted = createScriptedModels(clock);
  scripted.load(CONNECTION, script);
  const recorded: UsageEventInput[] = [];
  const stream = createStepStream({
    languageModel: (target) => scripted.model(target.connection.id ?? '', target.slug),
    targets: { target: () => TARGET },
    effort: { resolve: (saved) => ({ effective: saved, adjusted: false }), native: () => null },
    usage: {
      record(event) {
        recorded.push(event);
        return { usageEventId: `use_${recorded.length}`, recorded: true };
      },
    },
    clock,
    redactor: { redact: (text: string) => ({ text, hits: 0 }) },
  });
  return { clock, scripted, recorded, stream };
}

const TOOLS: StepStreamInput['tools'] = [
  { name: 'write_file', description: 'Writes.', inputSchema: { type: 'object' } },
];

function input(over: Partial<StepStreamInput> = {}): StepStreamInput {
  return {
    modelId: TARGET.modelId,
    purpose: 'chat',
    idempotencyKey: 'run_1:stp_1:0:fake-model:0',
    messages: [
      { role: 'system', content: 'You are Rune.' },
      { role: 'user', content: [{ type: 'text', text: 'hello' }] },
    ],
    tools: TOOLS,
    signal: new AbortController().signal,
    ...over,
  };
}

async function collect(parts: AsyncIterable<StepStreamPart>) {
  const out: StepStreamPart[] = [];
  for await (const part of parts) out.push(part);
  return out;
}

const text = (parts: StepStreamPart[]) =>
  parts
    .filter((p) => p.type === 'text-delta')
    .map((p) => p.text)
    .join('');

describe('scripted player: the script format (R125, L28 §5.2)', () => {
  it('reads every run fixture exactly as the fake model loader does', () => {
    for (const [name, fixture] of Object.entries(RUN_FIXTURES)) {
      expect(ScriptedScriptSchema.parse(fixture), name).toEqual(loadFakeScript(fixture));
    }
  });

  it('refuses what the loader refuses: `when.system`, unknown keys, a bad item', () => {
    const s = createScriptedModels(new FakeClock());
    for (const bad of [
      { turns: [{ when: { system: 'x' } }] },
      { turns: [{ stream: [{ text: 'a', colour: 'red' }] }] },
      { turns: [{ error: { kind: 'unknown' } }] },
      'not json',
    ]) {
      expect(() => s.load(CONNECTION, bad)).toThrow(
        expect.objectContaining({ code: 'rpc.invalid_input' }),
      );
    }
    expect(s.load(CONNECTION, JSON.stringify(RUN_FIXTURES.textReply))).toEqual({ turns: 1 });
  });

  it('names its provider with the bundle sentinel', () => {
    const s = createScriptedModels(new FakeClock());
    s.load(CONNECTION, RUN_FIXTURES.textReply);
    const model = s.model(CONNECTION, 'fake-model');
    expect(typeof model === 'object' && model.provider).toBe(SCRIPTED_MODEL_SENTINEL);
  });
});

describe('scripted player: streaming', () => {
  it('streams a text reply with usage and records the call JSON-safe', async () => {
    const h = harness(RUN_FIXTURES.textReply);
    const parts = await collect(h.stream(input()));
    expect(text(parts)).toBe('Hello! How can I help?');
    expect(parts.at(-1)).toMatchObject({ type: 'finish', finishReason: 'stop' });
    expect(h.recorded[0]).toMatchObject({ usage: { inputTokens: 120, outputTokens: 8 } });
    const calls = h.scripted.calls(CONNECTION);
    expect(calls).toHaveLength(1);
    expect(JSON.stringify(calls[0])).toContain('hello');
    expect(JSON.stringify(calls[0])).toContain('write_file');
  });

  it('reports a tool call, then matches `toolResultFor` on the next call', async () => {
    const h = harness(RUN_FIXTURES.writeNeedsApproval);
    const first = await collect(h.stream(input()));
    const call = first.find((p) => p.type === 'tool-call');
    expect(call).toMatchObject({ toolName: 'write_file', input: { path: 'notes.md' } });
    const second = await collect(
      h.stream(
        input({
          messages: [
            ...input().messages,
            {
              role: 'assistant',
              content: [
                { type: 'tool-call', toolCallId: 'call_1', toolName: 'write_file', input: {} },
              ],
            },
            {
              role: 'tool',
              content: [
                {
                  type: 'tool-result',
                  toolCallId: 'call_1',
                  toolName: 'write_file',
                  output: { type: 'text', value: 'ok' },
                },
              ],
            },
          ],
        }),
      ),
    );
    expect(text(second)).toBe('Done: notes.md is written.');
  });

  it('a turn whose `when` does not match is skipped; a strict script fails an unscripted call', async () => {
    const h = harness({
      turns: [{ when: { lastUserIncludes: 'other' }, stream: [{ text: 'no' }] }],
    });
    await expect(collect(h.stream(input()))).rejects.toMatchObject({
      code: 'provider.bad_response',
    });
    expect(h.recorded[0]).toMatchObject({ status: 'error' });
  });

  it('`delayMs` waits on the Core clock; `costUsd` is reported as the billed cost', async () => {
    const h = harness({
      turns: [
        {
          stream: [{ text: 'a' }, { text: 'b', delayMs: 5_000 }],
          usage: { input: 1, output: 1, costUsd: 0.25 },
        },
      ],
    });
    const parts: StepStreamPart[] = [];
    const run = (async () => {
      for await (const part of h.stream(input())) parts.push(part);
    })();
    await new Promise((r) => setImmediate(r));
    for (let i = 0; i < 20 && text(parts) !== 'a'; i += 1)
      await new Promise((r) => setImmediate(r));
    expect(text(parts)).toBe('a');
    h.clock.advance(5_000);
    await run;
    expect(text(parts)).toBe('ab');
    expect(h.recorded[0]).toMatchObject({ providerCostMicro: 250_000 });
  });

  it('a cut call is recorded in `aborts` with the turn`s usageOnAbort', async () => {
    const h = harness({
      turns: [
        {
          stream: [{ text: 'partial' }, { text: 'more', delayMs: 1_000 }],
          usageOnAbort: { input: 10, output: 3 },
        },
      ],
    });
    const cut = new AbortController();
    const run = (async () => {
      for await (const part of h.stream(input({ signal: cut.signal }))) {
        if (part.type === 'text-delta') cut.abort();
      }
    })();
    await expect(run).rejects.toMatchObject({ code: 'rpc.cancelled' });
    expect(h.scripted.aborts(CONNECTION)).toEqual([{ call: 0, usage: { input: 10, output: 3 } }]);
  });
});
