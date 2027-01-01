import { describe, expect, it } from 'vitest';
import { badName } from './archive-check';

/** L02 §5.10 entry names; review M1 #12 (names that resolve elsewhere on Windows). */
describe('archive entry names', () => {
  it('accepts the names an export writes', () => {
    for (const name of [
      'manifest.json',
      'db/koda.db',
      `blobs/sha256/ab/cd/${'ab'.repeat(32)}`,
      'workspace/agents/scout/AGENT.md',
      'workspace/agents/scout/notes.v2.txt',
      'workspace/agents/scout/',
    ]) {
      expect(badName(name), name).toBeNull();
    }
  });

  it('L02 AC 12: refuses colons, trailing dots or spaces, device names and reserved characters', () => {
    const cases: [string, string][] = [
      ['workspace/agents/a/b:c', 'colon'],
      ['workspace/agents/a/file.txt:stream', 'colon'],
      ['workspace/agents/a./x', 'trailing_dot_space'],
      ['workspace/agents/a /x', 'trailing_dot_space'],
      ['workspace/agents/CON', 'reserved_name'],
      ['workspace/agents/scout/nul.txt', 'reserved_name'],
      ['workspace/agents/Com1.md', 'reserved_name'],
      ['workspace/agents/lpt9', 'reserved_name'],
      ['workspace/agents/a<b', 'bad_char'],
      ['workspace/agents/a\u0001b', 'bad_char'],
    ];
    for (const [name, problem] of cases) expect(badName(name), name).toBe(problem);
  });
});
