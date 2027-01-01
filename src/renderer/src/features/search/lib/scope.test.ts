import { describe, expect, it } from 'vitest';
import { parseScope, scopeGroup, scopePrefix } from './scope';

describe('parseScope', () => {
  it('L25 §5.1: keeps a numeric pull query intact through typing and respects explicit scope', () => {
    expect(parseScope('#')).toEqual({ scope: null, query: '#' });
    expect(parseScope('#4')).toEqual({ scope: null, query: '#4' });
    expect(parseScope('#42')).toEqual({ scope: null, query: '#42' });
    expect(parseScope('#42', 'channels')).toEqual({ scope: 'channels', query: '#42' });
    expect(parseScope('#42launch')).toEqual({ scope: 'channels', query: '42launch' });
    expect(parseScope('#launch')).toEqual({ scope: 'channels', query: 'launch' });
  });
  it('reads each prefix', () => {
    expect(parseScope('@nova')).toEqual({ scope: 'agents', query: 'nova' });
    expect(parseScope('#launch')).toEqual({ scope: 'channels', query: 'launch' });
    expect(parseScope('> theme')).toEqual({ scope: 'commands', query: 'theme' });
    expect(parseScope('/git')).toEqual({ scope: 'settings', query: 'git' });
  });

  it('leaves plain queries alone', () => {
    expect(parseScope('pricing')).toEqual({ scope: null, query: 'pricing' });
    expect(parseScope('')).toEqual({ scope: null, query: '' });
  });

  it('keeps an active scope and treats prefixes as text', () => {
    expect(parseScope('/tmp', 'agents')).toEqual({ scope: 'agents', query: '/tmp' });
  });

  it('only treats the first character as a prefix', () => {
    expect(parseScope('a@b')).toEqual({ scope: null, query: 'a@b' });
  });
});

describe('scope helpers', () => {
  it('maps channels to the conversations group', () => {
    expect(scopeGroup('channels')).toBe('conversations');
    expect(scopeGroup('tasks')).toBe('tasks');
  });

  it('finds the prefix of a scope', () => {
    expect(scopePrefix('commands')).toBe('>');
    expect(scopePrefix('tasks')).toBeUndefined();
  });
});
