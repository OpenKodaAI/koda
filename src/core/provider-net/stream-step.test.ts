import { describe, expect, it, vi } from 'vitest';
import type { UsageEventInput } from '@koda/contracts/entities/usage';
import { FakeLanguageModel, type FakeScriptInput } from '../../../test/fake-model';
import { FakeClock, KodaError } from '../kernel';
import type { ModelTarget } from './ports';
import { failureUsage } from './failure-usage';
import { createStepStream, type StepStreamInput, type StepStreamPart } from './stream-step';
import { PROFILE, connection } from './testing';

/** The native runtime's step (L05 §5.2, AC 3; L21 §5.1, AC 8; R115) against the fake model. */

const conn = connection('anthropic');
const TARGET: ModelTarget = {
  modelId: `${conn.id ?? 'draft'}:fake-model`,
  slug: 'fake-model',
  profile: { ...PROFILE, slug: 'fake-model' },
  connection: conn,
  credential: null,
  source: 'api',
};

function harness(script: FakeScriptInput, failedWrites = 0) {
  const clock = new FakeClock(1_000);
  const model = new FakeLanguageModel(script, 'fake-model', { clock });
  const recorded: UsageEventInput[] = [];
  const stream = createStepStream({
    languageModel: () => model,
    targets: { target: () => TARGET },
    effort: { resolve: (saved) => ({ effective: saved, adjusted: false }), native: () => null },
    usage: {
      record(event) {
        recorded.push(event);
        if (recorded.length <= failedWrites) throw new Error('ledger unavailable');
        return { usageEventId: `use_${recorded.length}`, recorded: true };
      },
    },
    clock,
    redactor: { redact: (text: string) => ({ text, hits: 0 }) },
  });
  return { clock, model, recorded, stream };
}

function input(over: Partial<StepStreamInput> = {}): StepStreamInput {
  return {
    modelId: TARGET.modelId,
    purpose: 'chat',
    idempotencyKey: 'run_1:stp_1:0:fake-model:0',
    messages: [
      { role: 'system', content: 'You are Rune.' },
      { role: 'user', content: [{ type: 'text', text: 'hello' }] },
    ],
    tools: [
      {
        name: 'write_file',
        description: 'Writes a file.',
        inputSchema: {
          type: 'object',
          properties: { path: { type: 'string' } },
          required: ['path'],
        },
      },
    ],
    attribution: { runId: 'run_1', stepId: 'stp_1' },
    signal: new AbortController().signal,
    ...over,
  };
}

async function collect(parts: AsyncIterable<StepStreamPart>) {
  const out: StepStreamPart[] = [];
  for await (const part of parts) out.push(part);
  return out;
}

describe('streamStep (native runtime step)', () => {
  it('maps text, reasoning and the finish with usage, writing one ledger row', async () => {
    const h = harness({
      turns: [
        {
          stream: [{ reasoning: 'thinking' }, { text: 'Hello there' }],
          usage: { input: 12, output: 4 },
          finish: 'stop',
        },
      ],
    });
    const parts = await collect(h.stream(input()));
    expect(
      parts
        .filter((p) => p.type === 'text-delta')
        .map((p) => p.text)
        .join(''),
    ).toBe('Hello there');
    expect(parts.some((p) => p.type === 'reasoning-delta')).toBe(true);
    const finish = parts.at(-1);
    expect(finish).toMatchObject({ type: 'finish', finishReason: 'stop', usageEventId: 'use_1' });
    expect(h.recorded).toHaveLength(1);
    expect(h.recorded[0]).toMatchObject({
      purpose: 'chat',
      status: 'ok',
      calls: 1,
      attribution: { runId: 'run_1', stepId: 'stp_1' },
      usage: { inputTokens: 12, outputTokens: 4 },
    });
  });

  it.each(['the end', 'an error', 'a cut'])(
    'L09 §5.13: the row of a call takes its place in the budgets in one turn, at %s (R5755)',
    async (how) => {
      const h = harness({
        turns: [
          how === 'an error'
            ? { error: { kind: 'auth' } }
            : { stream: [{ text: 'one' }, { text: 'two' }], usage: { input: 1, output: 1 } },
        ],
      });
      const rows: number[] = [];
      const settle = () => {
        rows.push(h.recorded.length);
        queueMicrotask(() => rows.push(h.recorded.length));
      };
      const read = async () => {
        for await (const part of h.stream(input({ settle })))
          if (how === 'a cut' && part.type === 'text-delta') return;
      };
      await read().catch(() => undefined);
      expect(rows).toEqual([0, 1]);
    },
  );

  it('L05 AC 3: tools reach the model without execute; the call is reported, never run', async () => {
    const h = harness({
      turns: [
        {
          stream: [{ toolCall: { name: 'write_file', args: { path: 'a.txt' }, id: 'call_1' } }],
          usage: { input: 5, output: 2 },
          finish: 'tool-calls',
        },
      ],
    });
    const parts = await collect(h.stream(input()));
    expect(parts).toContainEqual({
      type: 'tool-call',
      toolCallId: 'call_1',
      toolName: 'write_file',
      input: { path: 'a.txt' },
    });
    expect(parts.at(-1)).toMatchObject({ type: 'finish', finishReason: 'tool-calls' });
    // The SDK received the definition only: there is nothing it could execute.
    const tools = h.model.calls[0]?.tools ?? [];
    expect(tools.map((t) => t.name)).toEqual(['write_file']);
    expect(parts.filter((p) => p.type === 'tool-call')).toHaveLength(1);
  });

  it('L21 AC 8: an aborted stream writes an aborted row with no usage (the ledger estimates it)', async () => {
    const h = harness({
      turns: [{ stream: [{ text: 'partial ' }, { text: 'rest', delayMs: 1_000 }] }],
    });
    const cut = new AbortController();
    const parts: StepStreamPart[] = [];
    const run = (async () => {
      for await (const part of h.stream(input({ signal: cut.signal }))) {
        parts.push(part);
        if (part.type === 'text-delta') cut.abort();
      }
    })();
    await expect(run).rejects.toMatchObject({ code: 'rpc.cancelled' });
    expect(h.recorded).toHaveLength(1);
    expect(h.recorded[0]).toMatchObject({ status: 'aborted', usage: null });
  });

  it('a consumer that stops reading (steer) still leaves one aborted row', async () => {
    const h = harness({ turns: [{ stream: [{ text: 'one' }, { text: 'two' }] }] });
    for await (const part of h.stream(input())) {
      if (part.type === 'text-delta') break;
    }
    expect(h.recorded).toHaveLength(1);
    expect(h.recorded[0]).toMatchObject({ status: 'aborted', errorCode: 'rpc.cancelled' });
  });

  it.each([1, 2])(
    'adv-m3 r2 N13: preserve the provider failure when %i ledger writes fail',
    async (failedWrites) => {
      const h = harness(
        { turns: [{ error: { kind: 'rate_limit', retryAfterS: 90 } }] },
        failedWrites,
      );
      const parts: StepStreamPart[] = [];
      await expect(
        (async () => {
          for await (const part of h.stream(input())) parts.push(part);
        })(),
      ).rejects.toMatchObject({ code: 'provider.rate_limited' });
      expect(parts.at(-1)).toEqual({
        type: 'failed',
        usageEventId: failedWrites === 1 ? 'use_2' : null,
        retryAfterMs: 90_000,
      });
      expect(h.recorded).toHaveLength(2);
      expect(h.recorded[0]).toMatchObject({
        status: 'error',
        usage: {},
        errorCode: 'provider.rate_limited',
      });
      expect(h.recorded[1]).toEqual(h.recorded[0]);
    },
  );

  it('adv-m3 engine #13, #5: a failed call yields its ledger row and the reset hint before the error', async () => {
    const h = harness({ turns: [{ error: { kind: 'rate_limit', retryAfterS: 90 } }] });
    const parts: StepStreamPart[] = [];
    const failure = await (async () => {
      for await (const part of h.stream(input())) parts.push(part);
    })().catch((e: unknown) => e);
    expect(failure).toMatchObject({ code: 'provider.rate_limited' });
    expect(parts.at(-1)).toEqual({ type: 'failed', usageEventId: 'use_1', retryAfterMs: 90_000 });
    expect(h.recorded).toHaveLength(1);
  });

  it('adv-m3 engine #13: an aborted call yields its ledger row before the error', async () => {
    const h = harness({
      turns: [{ stream: [{ text: 'partial ' }, { text: 'rest', delayMs: 1_000 }] }],
    });
    const cut = new AbortController();
    const parts: StepStreamPart[] = [];
    await (async () => {
      for await (const part of h.stream(input({ signal: cut.signal }))) {
        parts.push(part);
        if (part.type === 'text-delta') cut.abort();
      }
    })().catch(() => undefined);
    expect(parts.at(-1)).toEqual({ type: 'failed', usageEventId: 'use_1', retryAfterMs: null });
  });

  it('adv-m3 engine #8: a stream that ends with an `error` finish is an error row in the ledger', async () => {
    const h = harness({ turns: [{ stream: [{ text: 'half' }], usage: { input: 3, output: 1 } }] });
    const original = h.model.doStream.bind(h.model);
    h.model.doStream = async (call) => {
      const result = await original(call);
      return {
        ...result,
        stream: result.stream.pipeThrough(
          new TransformStream({
            transform(part, out) {
              out.enqueue(
                part.type === 'finish'
                  ? { ...part, finishReason: { unified: 'error', raw: 'error' } }
                  : part,
              );
            },
          }),
        ),
      };
    };
    const parts = await collect(h.stream(input()));
    expect(parts.at(-1)).toMatchObject({ type: 'finish', finishReason: 'error' });
    expect(h.recorded[0]).toMatchObject({ status: 'error', errorCode: 'provider.bad_response' });
  });

  it('a vendor error is mapped to a KodaError and recorded as an error row', async () => {
    const h = harness({ turns: [{ error: { kind: 'auth' } }] });
    const failure = await collect(h.stream(input())).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(KodaError);
    expect(h.recorded[0]).toMatchObject({ status: 'error', usage: {} });
  });
});

describe('failed and aborted calls in the ledger (L21 §5.8; adv-m3 renderer #2)', () => {
  it('an error before any response (a 429) is billed nothing: zero counts, never an estimate', async () => {
    const h = harness({ turns: [{ error: { kind: 'rate_limit', retryAfterS: 1 } }] });
    await collect(h.stream(input())).catch(() => undefined);
    expect(h.recorded).toEqual([expect.objectContaining({ status: 'error', usage: {} })]);
  });

  it('a transport interruption after text aborts the stream and estimates missing usage', async () => {
    const h = harness({ turns: [{ stream: [{ text: 'half' }], usage: { input: 3, output: 1 } }] });
    const original = h.model.doStream.bind(h.model);
    h.model.doStream = async (call) => {
      const result = await original(call);
      return {
        ...result,
        stream: result.stream.pipeThrough(
          new TransformStream({
            transform(part, out) {
              if (part.type === 'finish') out.error(new Error('connection reset'));
              else out.enqueue(part);
            },
          }),
        ),
      };
    };
    await collect(h.stream(input())).catch(() => undefined);
    expect(h.recorded).toEqual([expect.objectContaining({ status: 'aborted', usage: null })]);
  });

  it('a stream aborted after the first part, before the finish, is estimated (usage null)', async () => {
    const h = harness({
      turns: [{ stream: [{ text: 'partial ' }, { text: 'rest', delayMs: 1_000 }] }],
    });
    const cut = new AbortController();
    await (async () => {
      for await (const part of h.stream(input({ signal: cut.signal }))) {
        if (part.type === 'text-delta') cut.abort();
      }
    })().catch(() => undefined);
    expect(h.recorded).toEqual([expect.objectContaining({ status: 'aborted', usage: null })]);
  });

  it('a ledger failure on a successful call keeps the reply and retries once without usage (adv-m3 renderer #16)', async () => {
    const h = harness({ turns: [{ stream: [{ text: 'Hello' }], usage: { input: 4, output: 1 } }] });
    const attempts: UsageEventInput[] = [];
    const stream = createStepStream({
      languageModel: () => h.model,
      targets: { target: () => TARGET },
      effort: { resolve: (saved) => ({ effective: saved, adjusted: false }), native: () => null },
      usage: {
        record(event) {
          attempts.push(event);
          if (attempts.length === 1) throw new Error('disk I/O error');
          return { usageEventId: 'use_retry', recorded: true };
        },
      },
      clock: h.clock,
      redactor: { redact: (text: string) => ({ text, hits: 0 }) },
    });
    const parts = await collect(stream(input()));
    expect(parts.filter((p) => p.type === 'text-delta').map((p) => p.text)).toEqual(['Hello']);
    expect(parts.at(-1)).toMatchObject({ type: 'finish', usageEventId: 'use_retry' });
    expect(attempts.map((a) => a.usage)).toEqual([
      expect.objectContaining({ inputTokens: 4 }),
      null,
    ]);
  });
});

describe('failureUsage (L21 §5.8)', () => {
  it('reported usage wins; a rejected call is zero; anything else is estimated', () => {
    const usage = { inputTokens: 5, outputTokens: 1 };
    expect(failureUsage('aborted', { usage, responded: true })).toBe(usage);
    expect(failureUsage('error', { usage, responded: true })).toBe(usage);
    expect(failureUsage('error', { usage: null, responded: false })).toEqual({});
    expect(failureUsage('error', { usage: null, responded: true })).toBeNull();
    expect(failureUsage('aborted', { usage: null, responded: false })).toBeNull();
    expect(failureUsage('aborted', { usage: null, responded: true })).toBeNull();
  });
});

describe('R115: no URL download by the SDK', () => {
  it('a prompt image URL is refused, never fetched', async () => {
    const h = harness({ turns: [{ stream: [{ text: 'never' }] }] });
    const messages = [
      {
        role: 'user' as const,
        content: [{ type: 'image' as const, image: new URL('https://example.org/cat.png') }],
      },
    ];
    const failure = await collect(h.stream(input({ messages }))).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(KodaError);
    expect(h.model.calls).toHaveLength(0);
    expect(h.recorded.map((row) => row.usage)).toEqual([{}]);
  });

  it('allows inline image bytes to reach the model unchanged', async () => {
    const h = harness({ turns: [{ stream: [{ text: 'ok' }] }] });
    const bytes = Uint8Array.of(1, 2, 3);
    const result = await collect(
      h.stream(
        input({
          messages: [
            { role: 'user', content: [{ type: 'image', image: bytes, mediaType: 'image/png' }] },
          ],
        }),
      ),
    );
    expect(result.at(-1)).toMatchObject({ type: 'finish', finishReason: 'stop' });
    expect(h.model.calls[0]?.prompt).toMatchObject([
      { role: 'user', content: [{ type: 'file', data: { type: 'data', data: bytes } }] },
    ]);
  });

  it.each(['file', 'reasoning-file'] as const)(
    'refuses a generated %s URL before global fetch',
    async (type) => {
      const h = harness({ turns: [] });
      const url = new URL('https://example.invalid/generated.png');
      h.model.doStream = () =>
        Promise.resolve({
          stream: new ReadableStream({
            start(controller) {
              controller.enqueue({ type: 'stream-start', warnings: [] });
              controller.enqueue({ type, mediaType: 'image/png', data: { type: 'url', url } });
              controller.close();
            },
          }),
        });
      const download = vi
        .spyOn(globalThis, 'fetch')
        .mockRejectedValue(new Error('unexpected download'));
      try {
        await expect(collect(h.stream(input()))).rejects.toMatchObject({
          code: 'provider.invalid_url',
        });
        expect(download).not.toHaveBeenCalled();
        expect(h.recorded).toMatchObject([{ status: 'error', usage: null }]);
      } finally {
        download.mockRestore();
      }
    },
  );
});
