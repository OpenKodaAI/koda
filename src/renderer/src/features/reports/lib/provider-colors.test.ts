import { providerColors } from './provider-colors';

describe('providerColors', () => {
  it('gives every provider a distinct colour, brand colours first', () => {
    const colors = providerColors([
      { id: 'prv_anthropic', brand: 'anthropic' },
      { id: 'prv_openai', brand: 'openai' },
      { id: 'prv_xai', brand: 'xai' },
      { id: 'prv_ollama', brand: 'ollama' },
    ]);
    expect(colors.size).toBe(4);
    expect(new Set(colors.values()).size).toBe(4);
    expect(colors.get('prv_anthropic')).toMatch(/^#/);
  });
});
