import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { tempDir, testKernel } from '../kernel/testing';
import { createSandbox } from './sandbox';
import { fakeBackend, fakeProbe } from './testing';

let dir: ReturnType<typeof tempDir>;
let root: string;
let elsewhere: string;
beforeEach(() => {
  dir = tempDir('koda-sandbox-git-');
  root = join(realpathSync(dir.path), 'output');
  elsewhere = join(realpathSync(dir.path), 'outside');
  mkdirSync(root);
  mkdirSync(elsewhere);
});
afterEach(() => dir.cleanup());

async function confine() {
  const backend = fakeBackend();
  const sandbox = createSandbox({
    platform: 'linux',
    probe: fakeProbe({ bwrap: {}, socat: {}, rg: {} }),
    backend,
    context: () => ({ home: root, dataDirs: [], denylist: [] }),
    listDir: () => [],
    logger: testKernel().logger,
    osRelease: () => null,
  });
  await sandbox.probe();
  const child = await sandbox.confine({
    command: 'sh',
    args: [],
    cwd: root,
    env: {},
    profile: { proxyPort: 4100, readRoots: [], writeRoots: [root] },
  });
  return { release: child.release, deny: backend.wraps[0]?.config.denyWrite };
}

describe.skipIf(process.platform === 'win32')(
  'L09 AC 35: protect every existing and new Git directory under a write root',
  () => {
    it('confines nested, linked and multi-component module gitdirs, even in dependency trees', async () => {
      const git = join(root, 'a[b]', 'node_modules', 'pkg', '.git');
      const module = join(git, 'modules', 'group', 'sub');
      const pointer = join(root, 'linked', '.git');
      const linked = join(root, 'custom');
      mkdirSync(module, { recursive: true });
      mkdirSync(join(root, 'linked'));
      mkdirSync(linked);
      writeFileSync(join(git, 'config'), '[core]\n  fsmonitor = original\n');
      writeFileSync(pointer, 'gitdir: ../custom\n');
      const { release, deny } = await confine();
      await release();
      expect(deny).toEqual(
        expect.arrayContaining([
          pointer,
          join(git, 'config'),
          join(git, 'hooks'),
          join(module, 'config'),
          join(module, 'info'),
          join(linked, 'config'),
        ]),
      );
      expect(readFileSync(join(git, 'config'), 'utf8')).toContain('original');
    });

    it('isolates unsafe new metadata without touching normal clone settings or worktree content', async () => {
      const { release } = await confine();
      const git = join(root, 'sub', '.git');
      const good = join(root, 'clone', '.git');
      mkdirSync(join(git, 'hooks'), { recursive: true });
      mkdirSync(join(good, 'hooks'), { recursive: true });
      writeFileSync(join(git, 'config'), '[core]\n\tfsMonitor = unexpected\n');
      writeFileSync(join(git, 'hooks', 'pre-commit'), 'unexpected');
      writeFileSync(join(git, 'config.worktree'), '[filter "x"]\n\tprocess = unexpected\n');
      writeFileSync(join(git, 'commondir'), '../unsafe');
      writeFileSync(join(root, 'sub', 'README'), 'keep');
      writeFileSync(
        join(good, 'config'),
        '[core]\n\tbare = false\n[remote "origin"]\n\turl = /tmp/local\n',
      );
      writeFileSync(join(good, 'hooks', 'pre-commit.sample'), 'sample');
      await release();
      for (const part of ['config', 'hooks/pre-commit', 'config.worktree', 'commondir']) {
        expect(existsSync(join(git, part)), part).toBe(false);
      }
      expect(readFileSync(join(root, 'sub', 'README'), 'utf8')).toBe('keep');
      expect(readFileSync(join(good, 'config'), 'utf8')).toContain('url = /tmp/local');
      expect(readFileSync(join(good, 'hooks', 'pre-commit.sample'), 'utf8')).toBe('sample');
    });

    it('quarantines a newly written gitdir pointer without treating its target as a new repository', async () => {
      const target = join(root, 'unrelated');
      mkdirSync(target);
      writeFileSync(join(target, 'config'), 'leave me alone');
      const { release } = await confine();
      const pointer = join(root, '.git');
      writeFileSync(pointer, 'gitdir: unrelated\n');
      await release();
      expect(existsSync(pointer)).toBe(false);
      expect(readFileSync(join(target, 'config'), 'utf8')).toBe('leave me alone');
    });

    it('does not follow or alter a new link to a directory outside the writable roots', async () => {
      const { release } = await confine();
      const git = join(root, 'sub', '.git');
      mkdirSync(join(root, 'sub'));
      writeFileSync(join(elsewhere, 'config'), '[core]\n  fsmonitor = original\n');
      symlinkSync(elsewhere, git, 'junction');
      await release();
      expect(existsSync(git)).toBe(false);
      expect(readFileSync(join(elsewhere, 'config'), 'utf8')).toContain('original');
    });
  },
);
