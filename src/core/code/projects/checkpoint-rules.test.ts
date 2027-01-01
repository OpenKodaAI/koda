import { mkdir, readFile, truncate, unlink } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { checkpointStart } from './checkpoint-exclusions';
import { migratedTestDb, seedToolRun } from '../../db/testing';
import { checkpointCheckout } from './checkpoints.testing';

function checkout(format: 'sha1' | 'sha256') {
  const t = migratedTestDb();
  return checkpointCheckout(t, seedToolRun(t), format);
}

describe.each(['sha1', 'sha256'] as const)('%s Git checkout rules', (format) => {
  it('L06 AC 21: protect files ignored at capture or restore, even across changes to the rules', async () => {
    const { write, read, path, capture, git } = await checkout(format);
    await mkdir(path('cache'));
    await write('.gitignore', 'a.md\nlocal.txt\ncache/\n');
    await write('local.txt', 'preexisting');
    await write('cache/old.txt', 'old');
    const before = await readFile(path('.git/index'));
    const { paths, restore } = await capture(async () => {
      await write('.gitignore', 'a.md\n');
      await write('a.md', 'tracked during run');
      await write('new.txt', 'created');
      await write('keep.txt', 'newly ignored');
    });
    expect(paths).toContain('local.txt');
    expect(paths).toContain('cache/old.txt');
    await write('.git/info/exclude', 'local.txt\nkeep.txt\n');
    const restored = await restore();
    expect(await read('local.txt')).toBe('preexisting');
    expect(await read('cache/old.txt')).toBe('old');
    expect(await read('keep.txt')).toBe('newly ignored');
    expect(await read('a.md')).toBe('base\n');
    await expect(read('new.txt')).rejects.toMatchObject({ code: 'ENOENT' });
    expect(restored).toEqual(['.gitignore', 'a.md', 'new.txt']);
    expect(await readFile(path('.git/index'))).toEqual(before);
    expect(await git('diff', '--cached', '--name-only')).toBe('');
  });
  it('L06 AC 21: an omitted large file and a single ignored child do not protect their new sibling', async () => {
    const { write, path, capture, git, read } = await checkout(format);
    await mkdir(path('group'));
    await write('group/archive.bin', '');
    await truncate(path('group/archive.bin'), 10 * 1024 * 1024 + 1);
    await write('group/omitted.txt', 'original');
    await write('.gitignore', 'group/omitted.txt\n');
    const { restore, start } = await capture(async () => {
      await write('group/archive.bin', 'small');
      await write('.gitignore', '');
      await write('group/new.txt', 'new');
    });
    const body = await git('cat-file', 'commit', start.ref);
    expect(body).toMatch(/run-start\n\nKoda-Exclusions-v1(?:\n[0-9a-f]{64}){2}$/);
    expect(body).not.toContain('group');
    expect(await restore()).toEqual(['.gitignore', 'group/new.txt']);
    expect(await read('group/omitted.txt')).toBe('original');
    expect(await read('group/archive.bin')).toBe('small');
    await expect(read('group/new.txt')).rejects.toMatchObject({ code: 'ENOENT' });
  });
  it('L06 AC 22: respect current exclusions even for an absent file and a legacy start', async () => {
    const { write, path, read, capture, git, deps, copy } = await checkout(format);
    await write('previous.txt', 'previous');
    const { restore, start } = await capture(() => unlink(path('previous.txt')));
    expect(await git('cat-file', 'commit', start.ref)).toMatch(/\n\nrun-start$/);
    await write('.git/info/exclude', '*.txt\n');
    expect(await restore()).toEqual([]);
    await expect(read('previous.txt')).rejects.toMatchObject({ code: 'ENOENT' });
    for (const body of [
      'run-start\n\nKoda-Exclusions-v1\nbroken',
      'run-start\n\nKoda-Exclusions-v1',
      'run-end',
    ]) {
      const invalid = await git('commit-tree', start.treeSha, '-m', body);
      await expect(checkpointStart(deps, copy, invalid)).rejects.toMatchObject({
        code: 'rewind.no_checkpoint',
      });
    }
    await write('.git/info/exclude', '');
    expect(await restore()).toEqual(['previous.txt']);
    expect(await read('previous.txt')).toBe('previous');
  });
  it('L06 AC 22: a change of exclusion during review cannot authorize deleting a new file', async () => {
    const { write, read, capture, deps } = await checkout(format);
    const { restore } = await capture(() => write('cache.txt', 'preserve'));
    const original = deps.workspace.readFile;
    let changed = false;
    deps.workspace.readFile = async (...args) => {
      const bytes = await original(...args);
      if (!changed && args[0].endsWith('cache.txt')) {
        changed = true;
        await write('.git/info/exclude', 'cache.txt\n');
      }
      return bytes;
    };
    await expect(restore()).rejects.toMatchObject({ code: 'rewind.conflict' });
    expect(await read('cache.txt')).toBe('preserve');
    expect(await restore()).toEqual([]);
  });
  it('L06 AC 21 / L06 AC 22: compare a CRLF worktree with normalized Git content and still detect later edits', async () => {
    const { write, read, capture, git } = await checkout(format);
    await write('.gitattributes', '*.txt text eol=crlf\n');
    await write('lines.txt', 'before\r\n');
    const { end, restore } = await capture(() => write('lines.txt', 'after\r\n'));
    expect(await git('rev-parse', end.ref + ':lines.txt')).toBe(
      await git('hash-object', '--', 'lines.txt'),
    );
    await write('lines.txt', 'manual\r\n');
    await expect(restore()).rejects.toMatchObject({
      code: 'rewind.conflict',
      messageRef: { params: { paths: 'lines.txt' } },
    });
    await write('lines.txt', 'after\r\n');
    await restore();
    expect(await read('lines.txt')).toBe('before\r\n');
  });
});
