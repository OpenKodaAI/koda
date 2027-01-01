import { execFileSync } from 'node:child_process';
import { access, appendFile, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { setup } from './testing';

function installed() {
  try {
    execFileSync('git', ['lfs', 'version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}
const pointer = /^version https:\/\/git-lfs\.github\.com\/spec\/v1\n/;
const content = (letter: string) => letter.repeat(6000);

async function repository() {
  const t = await setup('sha1', migratedTestDb());
  await writeFile(
    join(t.root, '.gitconfig'),
    '[filter "lfs"]\nclean = git-lfs clean -- %f\nsmudge = git-lfs smudge -- %f\nprocess = git-lfs filter-process\nrequired = true\n',
  );
  const requests: (string | undefined)[] = [];
  const server = createServer((request, response) => {
    requests.push(request.url);
    response.writeHead(404).end();
  });
  await new Promise<void>((done) => {
    server.listen(0, '127.0.0.1', done);
  });
  onTestFinished(() => {
    server.close();
  });
  const { port } = server.address() as AddressInfo;
  await appendFile(t.config, '\n[lfs]\nurl = http://127.0.0.1:' + port + '/lfs\n');
  await t.commit('.gitattributes', '*.bin filter=lfs diff=lfs merge=lfs -text\n');
  await t.commit('art.bin', content('a'));
  await t.commit('gone.bin', content('g'));
  const file = (name: string, dir = t.cwd) => readFile(join(dir, name), 'utf8');
  /** Another clone may have never downloaded this object. */
  async function forget(name: string) {
    const { stdout } = await t.run(['show', 'HEAD:' + name]);
    const oid = /^oid sha256:([0-9a-f]{64})$/m.exec(stdout.toString())?.[1];
    if (!oid) throw new Error('Missing pointer');
    const object = join(t.cwd, '.git/lfs/objects', oid.slice(0, 2), oid.slice(2, 4), oid);
    expect((await stat(object)).size).toBe(6000);
    await rm(object);
  }
  return { ...t, requests, file, forget };
}

describe.skipIf(!installed())('L20 §5.22 / R4051: Git LFS content', () => {
  it('returns stored content on restore and stash, and never asks the server for the rest', async () => {
    const { cwd, run, file, forget, requests } = await repository();
    await writeFile(join(cwd, 'art.bin'), content('b'));
    await run(['stash', 'push']);
    expect(await file('art.bin')).toBe(content('a'));
    await run(['stash', 'pop', '--index', 'stash@{0}']);
    expect(await file('art.bin')).toBe(content('b'));
    // A status refresh runs the clean filter, which would store the object again.
    await rm(join(cwd, 'gone.bin'));
    await forget('gone.bin');
    await run(['restore', '--worktree', '--source=HEAD', '--', 'art.bin', 'gone.bin']);
    expect(await file('art.bin')).toBe(content('a'));
    expect(await file('gone.bin')).toMatch(pointer);
    expect(requests).toEqual([]);
  });

  it('gives a new worktree and another branch the stored content', async () => {
    const { cwd, root, run, commit, file, requests } = await repository();
    const copy = join(root, 'copy');
    await run(['worktree', 'add', '-b', 'topic', '--end-of-options', copy, 'HEAD']);
    expect(await file('art.bin', copy)).toBe(content('a'));
    await run(['branch', '--end-of-options', 'older']);
    await commit('art.bin', content('c'));
    await run(['switch', '--no-guess', '--end-of-options', 'older']);
    expect(await readFile(join(cwd, 'art.bin'), 'utf8')).toBe(content('a'));
    expect(requests).toEqual([]);
  });

  it.each([
    ['standalonetransferagent = x\n[lfs "customtransfer.x"]\npath = ', 'program'],
    ['concurrenttransfers = 1\n#', 'unknown'],
  ])('leaves pointers when the repository sets its own LFS transfer: %j (%s)', async (setting) => {
    const { cwd, config, run, file, forget, requests } = await repository();
    const marker = join(cwd, 'marker');
    await forget('gone.bin');
    // Git reads a backslash in its configuration as an escape.
    const program = 'touch ' + marker.replaceAll('\\', '/');
    await appendFile(config, '\n[lfs]\n' + setting + program + '\n');
    await rm(join(cwd, 'gone.bin'));
    await rm(join(cwd, 'art.bin'));
    await run(['restore', '--worktree', '--source=HEAD', '--', 'art.bin', 'gone.bin']);
    expect(await file('art.bin')).toMatch(pointer);
    expect(await file('gone.bin')).toMatch(pointer);
    await expect(access(marker)).rejects.toThrow();
    expect(requests).toEqual([]);
  });

  it('R4056: the format key Git LFS adds on first use does not ask for a new confirmation', async () => {
    const { cwd, run, inspect, config } = await repository();
    const used = await readFile(config, 'utf8');
    const added = /(\[lfs\]\n.*\n)\s*repositoryformatversion = 0\n/;
    expect(used).toMatch(added);
    const before = used.replace(added, '$1');
    await writeFile(config, before);
    const { gitConfigHash } = await inspect();
    await writeFile(join(cwd, 'new.bin'), content('n'));
    await run(['add', '--', 'new.bin'], { trustedHash: gitConfigHash });
    expect(await readFile(config, 'utf8')).not.toBe(before);
    expect((await inspect()).gitConfigHash).toBe(gitConfigHash);
    await appendFile(config, '\n[lfs]\nrepositoryformatversion = 1\n');
    expect((await inspect()).gitConfigHash).not.toBe(gitConfigHash);
  });
});
