import { describe, expect, it } from 'vitest';
import { parseModelsDev } from './models-dev';

const chat = {
  id: 'gpt-x',
  name: 'GPT X',
  modalities: { input: ['text'], output: ['text'] },
  limit: { context: 128_000, output: 16_000 },
};

describe('parseModelsDev', () => {
  it('L04 §5.3: an entry of a kind Koda does not map is skipped before validation', () => {
    const outcome = parseModelsDev({
      openai: {
        id: 'openai',
        models: {
          'gpt-x': chat,
          // An image model with no `limit` and no `modalities` must not reject the body.
          'img-1': { id: 'img-1', name: 'Image 1', type: 'image' },
          'rerank-1': { id: 'rerank-1', name: 'Rerank', type: 'reranking', limit: 'n/a' },
        },
      },
    });
    expect(outcome).toEqual({
      ok: true,
      providers: [{ id: 'openai', models: [expect.objectContaining({ id: 'gpt-x' })] }],
    });
  });

  it('L04 §5.3: an invalid entry of a mapped kind still rejects the whole body', () => {
    const broken = { ...chat, id: 'emb-1', type: 'embedding', limit: undefined };
    const outcome = parseModelsDev({ openai: { id: 'openai', models: { 'emb-1': broken } } });
    expect(outcome).toEqual({ ok: false, detail: expect.stringContaining('openai.emb-1') });
    const untyped = { ...chat, limit: undefined };
    expect(parseModelsDev({ openai: { id: 'openai', models: { a: untyped } } }).ok).toBe(false);
  });
});
