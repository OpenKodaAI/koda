import { describe, expect, it } from 'vitest';
import { nameFromPrompt } from './name';

describe('nameFromPrompt', () => {
  it('takes the first sentence, without variables', () => {
    expect(nameFromPrompt('Summarize what changed since {{last_run}}. Then stop.')).toBe(
      'Summarize what changed since',
    );
  });

  it('cuts a long sentence between words', () => {
    const name = nameFromPrompt('Check for outdated dependencies and group every patch update');
    expect(name).toBe('Check for outdated dependencies and');
  });

  it('has nothing to say about an empty prompt', () => {
    expect(nameFromPrompt('  {{date}} ')).toBe('');
  });
});
