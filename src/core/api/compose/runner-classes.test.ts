import { describe, expect, it } from 'vitest';
import { shellLineClasses } from './runner-classes';

describe('shell line classes (L08 §5.10, L09 §5.7.3)', () => {
  it('a plain line is `execute` (G alone downgrades a read-only line, with the sandbox on)', () => {
    expect(shellLineClasses('ls -la')).toEqual(['execute']);
    // Lines are parsed for the local shell (L09 §5.7.2): `/dev/null` is the null device only on
    // POSIX; in PowerShell `> /dev/null` writes a file `\dev\null`, so it adds `write` there.
    expect(shellLineClasses('cat notes.md > /dev/null')).toEqual(
      process.platform === 'win32' ? ['execute', 'write'] : ['execute'],
    );
  });

  it('an output redirection adds `write`; classes are only ever added, never removed', () => {
    expect(shellLineClasses('echo hi > out.txt')).toEqual(['execute', 'write']);
    expect(shellLineClasses('make 2> errors.log')).toEqual(['execute', 'write']);
    expect(shellLineClasses('timeout 5 sh -c "echo x" >> log')).toEqual(['execute', 'write']);
    for (const line of ['ls', 'rm -rf /', 'eval "$X"', '))) bad'])
      expect(shellLineClasses(line)).toContain('execute');
  });
});
