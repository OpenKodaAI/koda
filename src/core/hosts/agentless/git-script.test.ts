import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { PASSIVE } from './git-script';

const passive = (text: string) =>
  spawnSync('awk', [PASSIVE], { input: text, env: { ...process.env, LC_ALL: 'C' } }).status === 0;

describe.skipIf(process.platform === 'win32')(
  'L09 AC 35: a new Git configuration on a host',
  () => {
    it.each([
      ['nothing', ''],
      ['what git init writes', '[core]\n\trepositoryformatversion = 0\n\tfilemode = true\n'],
      [
        'what git clone writes',
        '[remote "origin"]\r\n\turl = ssh://git@example.com:22/a/b.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n[branch "main"]\n\tremote = origin\n\tmerge = refs/heads/main\n',
      ],
      ['a comment', '# text\n; more\n[extensions]\n\tobjectFormat = sha256\n'],
    ])('leaves %s', (_, text) => {
      expect(passive(text)).toBe(true);
    });

    it.each([
      ['a program for the state', '[core]\n\tfsmonitor = touch x\n'],
      ['a folder of hooks', '[core]\n\thooksPath = ../x\n'],
      ['another file', '[include]\n\tpath = ../x\n'],
      ['another file under a condition', '[includeIf "gitdir:/"]\n\tpath = ../x\n'],
      ['a driver', '[filter "x"]\n\tprocess = x\n'],
      ['an alias', '[alias]\n\tst = !x\n'],
      ['a helper in an address', '[remote "a"]\n\turl = ext::sh -c x\n'],
      ['an option as an address', '[remote "a"]\n\turl = --upload-pack=x\n'],
      ['quotes around an address', '[remote "a"]\n\turl = "ext::x"\n'],
      ['a program for one remote', '[remote "a"]\n\tuploadpack = x\n'],
      ['a line that goes on', '[core]\n\tbare = false\\\n'],
      ['a key on the line of its section', '[core] fsmonitor = x\n'],
      ['a key without a section', 'bare = false\n'],
      ['a key without a value', '[core]\n\tbare\n'],
      ['a section with a dot', '[core.x]\n\tbare = false\n'],
      ['a return in the middle', '[core]\n\tbare = false\rfsmonitor = x\n'],
    ])('puts %s aside', (_, text) => {
      expect(passive(text)).toBe(false);
    });
  },
);
