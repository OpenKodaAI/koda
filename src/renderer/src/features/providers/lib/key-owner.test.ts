import { describe, expect, it } from 'vitest';
import { readPasted } from './key-owner';

describe('readPasted', () => {
  it.each([
    ['sk-ant-api03-abcdefgh', 'anthropic'],
    ['sk-or-v1-abcdefgh', 'openrouter'],
    ['sk-proj-abcdefgh', 'openai'],
    ['AIzaSyabcdefgh', 'google'],
    ['xai-abcdefgh', 'xai'],
    ['sk-cp-abcdefgh', 'minimax'],
  ])('knows whose key %s is', (text, brand) => {
    expect(readPasted(text)).toEqual({ kind: 'key', text, brand });
  });

  it('takes the key out of what came with it', () => {
    expect(readPasted('export OPENAI_API_KEY="sk-proj-abcdefgh"\n')).toMatchObject({
      text: 'sk-proj-abcdefgh',
      brand: 'openai',
    });
  });

  it('asks nothing of a key that could be anybody’s', () => {
    expect(readPasted('sk-0123456789abcdef')).toEqual({
      kind: 'key',
      text: 'sk-0123456789abcdef',
    });
  });

  it('tells an address from a key, and neither from a sentence', () => {
    expect(readPasted(' http://localhost:1234/v1 ')).toEqual({
      kind: 'address',
      text: 'http://localhost:1234/v1',
    });
    expect(readPasted('not a key at all').kind).toBe('none');
    expect(readPasted('short').kind).toBe('none');
  });
});
