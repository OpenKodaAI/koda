import { describe, expect, it } from 'vitest';
import { sectionName } from './use-section-name';

const translate = (kind: string) => `t:${kind}`;

describe('sectionName', () => {
  it('translates built-in sections that keep their default name', () => {
    expect(sectionName({ kind: 'agents', name: 'Agents' }, translate)).toBe('t:agents');
    expect(sectionName({ kind: 'channels', name: 'Channels' }, translate)).toBe('t:channels');
  });

  it('keeps user names', () => {
    expect(sectionName({ kind: 'custom', name: 'Launch' }, translate)).toBe('Launch');
    expect(sectionName({ kind: 'agents', name: 'Bots' }, translate)).toBe('Bots');
  });
});
