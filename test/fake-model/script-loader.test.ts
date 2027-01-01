import { generateText, streamText } from 'ai';
import { describe, expect, it } from 'vitest';
import { FakeClock } from '../../src/core/kernel';
import { FakeLanguageModel, loadFakeScript } from '.';

describe('fake model scripts over RPC (Q13)', () => {
  it('accepts systemIncludes and keeps strict mode as the default', () => {
    const script = loadFakeScript(
      JSON.stringify({ turns: [{ when: { systemIncludes: 'Koda' }, stream: [{ text: 'ok' }] }] }),
    );
    expect(script.strict).toBe(true);
    expect(script.turns[0]?.when?.systemIncludes).toBe('Koda');
  });

  it('refuses the in-process RegExp matcher', () => {
    expect(() => loadFakeScript({ turns: [{ when: { system: '/x/' } }] })).toThrow();
  });

  it('matches a turn by the system prompt text', async () => {
    const model = new FakeLanguageModel(
      loadFakeScript({
        turns: [
          { when: { systemIncludes: 'pirate' }, stream: [{ text: 'Arr' }] },
          { stream: [{ text: 'Hello' }] },
        ],
      }),
    );
    const result = await generateText({ model, system: 'You are a pirate.', prompt: 'Hi' });
    expect(result.text).toBe('Arr');
  });
});

describe('fake model M3 timing and aborts', () => {
  it('waits delayMs on the fake clock before a stream item', async () => {
    const clock = new FakeClock();
    const model = new FakeLanguageModel(
      { turns: [{ stream: [{ text: 'a' }, { text: 'b', delayMs: 500 }] }] },
      'fake-model',
      { clock },
    );
    const result = streamText({ model, prompt: 'Hi' });
    let text = '';
    const read = (async () => {
      for await (const delta of result.textStream) text += delta;
    })();
    for (let i = 0; i < 50; i += 1) await new Promise<void>((r) => setImmediate(r));
    expect(text).toBe('a');
    clock.advance(500);
    await read;
    expect(text).toBe('ab');
  });

  it('records usageOnAbort when the stream is cut', async () => {
    const model = new FakeLanguageModel({
      turns: [
        {
          stream: [{ abortAfterChunks: 1 }, { text: 'abcd', chunkSize: 1 }],
          usageOnAbort: { input: 12, output: 1 },
        },
      ],
    });
    const result = streamText({ model, prompt: 'Hi', maxRetries: 0, onError: () => undefined });
    await result.consumeStream();
    expect(model.aborts).toEqual([{ call: 0, usage: { input: 12, output: 1 } }]);
  });
});
