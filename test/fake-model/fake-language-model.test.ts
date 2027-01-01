import { APICallError, generateText, streamText } from 'ai';
import { describe, expect, it } from 'vitest';
import { FakeClock } from '../../src/core/kernel';
import { FakeLanguageModel, FakeModelError } from '.';

async function settle(): Promise<void> {
  for (let i = 0; i < 50; i += 1) await new Promise<void>((resolve) => setImmediate(resolve));
}

describe('FakeLanguageModel (L28 §5.2)', () => {
  it('answers a scripted turn through the real AI SDK and records the call', async () => {
    const model = new FakeLanguageModel({
      turns: [{ stream: [{ text: 'Hello' }], usage: { input: 10, output: 2 } }],
    });
    const result = await generateText({ model, prompt: 'Hi' });
    expect(result.text).toBe('Hello');
    expect(result.usage.inputTokens).toBe(10);
    expect(result.usage.outputTokens).toBe(2);
    expect(model.calls).toHaveLength(1);
  });

  it('streams text and matches a turn by the last user message', async () => {
    const model = new FakeLanguageModel({
      turns: [
        { when: { lastUserIncludes: 'weather' }, stream: [{ text: 'Sunny' }] },
        { stream: [{ text: 'Other' }] },
      ],
    });
    const result = streamText({ model, prompt: 'What is the weather?' });
    expect(await result.text).toBe('Sunny');
  });

  it('leaves usage unknown when the script omits it', async () => {
    const model = new FakeLanguageModel({ turns: [{ stream: [{ text: 'x' }], usage: 'omit' }] });
    const result = await generateText({ model, prompt: 'Hi' });
    expect(result.usage.inputTokens).toBeUndefined();
  });

  it('L28 AC 5: fails an unexpected call of a strict script', async () => {
    const model = new FakeLanguageModel({ turns: [] });
    await expect(generateText({ model, prompt: 'Hi', maxRetries: 0 })).rejects.toBeInstanceOf(
      FakeModelError,
    );
  });

  it('L28 AC 5: a non-strict script answers an unscripted call with an empty turn', async () => {
    const model = new FakeLanguageModel({ strict: false, turns: [] });
    expect((await generateText({ model, prompt: 'Hi' })).text).toBe('');
  });

  it('records the provider options of every call', async () => {
    const model = new FakeLanguageModel({ turns: [{ stream: [{ text: 'x' }] }] });
    await generateText({ model, prompt: 'Hi', providerOptions: { fake: { effort: 'high' } } });
    expect(model.calls[0]?.providerOptions).toEqual({ fake: { effort: 'high' } });
  });

  it('streams text in chunks paced by tokensPerSecond on the fake clock', async () => {
    const clock = new FakeClock();
    const model = new FakeLanguageModel(
      { turns: [{ stream: [{ text: 'abcdef', chunkSize: 2, tokensPerSecond: 10 }] }] },
      'fake-model',
      { clock },
    );
    const deltas: string[] = [];
    let done = false;
    const result = streamText({ model, prompt: 'Hi' });
    const reading = (async () => {
      for await (const delta of result.textStream) deltas.push(delta);
      done = true;
    })();
    await settle();
    expect(deltas).toEqual([]);
    let elapsed = 0;
    while (!done && elapsed < 1_000) {
      clock.advance(100);
      elapsed += 100;
      await settle();
    }
    await reading;
    expect(deltas).toEqual(['ab', 'cd', 'ef']);
    expect(elapsed).toBe(300);
  });

  it('waits delayMs on the fake clock before answering', async () => {
    const clock = new FakeClock();
    const model = new FakeLanguageModel(
      { turns: [{ delayMs: 5_000, stream: [{ text: 'late' }] }] },
      'fake-model',
      { clock },
    );
    let text: string | undefined;
    const pending = generateText({ model, prompt: 'Hi' }).then((r) => (text = r.text));
    await settle();
    clock.advance(4_999);
    await settle();
    expect(text).toBeUndefined();
    clock.advance(1);
    await pending;
    expect(text).toBe('late');
  });

  it('refuses a delay without a clock: no real timers', async () => {
    const model = new FakeLanguageModel({ turns: [{ delayMs: 10, stream: [{ text: 'x' }] }] });
    await expect(generateText({ model, prompt: 'Hi', maxRetries: 0 })).rejects.toMatchObject({
      kind: 'no-clock',
    });
  });

  it('drops the stream after abortAfterChunks with a network error', async () => {
    const model = new FakeLanguageModel({
      turns: [{ stream: [{ abortAfterChunks: 1 }, { text: 'abcd', chunkSize: 1 }] }],
    });
    const deltas: string[] = [];
    const errors: unknown[] = [];
    const result = streamText({
      model,
      prompt: 'Hi',
      onError: ({ error }) => void errors.push(error),
    });
    try {
      for await (const delta of result.textStream) deltas.push(delta);
    } catch (error) {
      errors.push(error);
    }
    expect(deltas).toEqual(['a']);
    expect(APICallError.isInstance(errors[0])).toBe(true);
  });

  it.each([
    [{ kind: 'rate_limit', retryAfterS: 7 } as const, 429],
    [{ kind: 'auth' } as const, 401],
    [{ kind: 'overloaded' } as const, 529],
    [{ kind: 'context_length' } as const, 400],
    [{ kind: 'billing' } as const, 402],
  ])('throws %o in the vendor shape (HTTP %i)', async (error, status) => {
    const model = new FakeLanguageModel({ turns: [{ error }] });
    const thrown = await generateText({ model, prompt: 'Hi', maxRetries: 0 }).catch(
      (e: unknown) => e,
    );
    expect(APICallError.isInstance(thrown)).toBe(true);
    expect((thrown as APICallError).statusCode).toBe(status);
    if (error.kind === 'rate_limit')
      expect((thrown as APICallError).responseHeaders?.['retry-after']).toBe('7');
  });

  it('throws network and timeout failures as the SDK does', async () => {
    const network = new FakeLanguageModel({ turns: [{ error: { kind: 'network' } }] });
    const a = await generateText({ model: network, prompt: 'Hi', maxRetries: 0 }).catch(
      (e: unknown) => e,
    );
    expect(APICallError.isInstance(a) && a.statusCode === undefined).toBe(true);
    const timeout = new FakeLanguageModel({ turns: [{ error: { kind: 'timeout' } }] });
    const b = await generateText({ model: timeout, prompt: 'Hi', maxRetries: 0 }).catch(
      (e: unknown) => e,
    );
    expect((b as Error).name).toBe('TimeoutError');
  });
});
