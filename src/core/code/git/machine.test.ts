import { appendFile, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { setup } from './testing';

/** What Git for Windows writes for the whole computer, as a file that the tests can name. */
const INSTALLED = `[core]
	autocrlf = true
	pager = touch marker
	fscache = true
[http]
	sslBackend = openssl
	sslCAInfo = C:/Program Files/Git/mingw64/etc/ssl/certs/ca-bundle.crt
	proxy = http://proxy.invalid
[credential]
	helper = manager
[filter "lfs"]
	process = touch marker
`;

async function installed(text: string) {
  const s = await setup('sha1', migratedTestDb());
  const file = join(s.root, 'machine');
  await writeFile(file, text);
  s.deps.env = { ...s.deps.env, GIT_CONFIG_SYSTEM: file };
  const status = async () => (await s.run(['status', '--porcelain'])).stdout.toString();
  const stored = async (name: string) => (await s.run(['show', `HEAD:${name}`])).stdout.toString();
  /** A new checkout, as "New worktree" makes it. */
  async function checkout(name: string) {
    const folder = join(s.root, 'other');
    await s.run(['worktree', 'add', '--detach', '--end-of-options', folder, 'HEAD']);
    return readFile(join(folder, name), 'utf8');
  }
  return { ...s, status, stored, checkout };
}

it('R5111: lines end in a checkout as the Git of this computer was told', async () => {
  const s = await installed(INSTALLED);
  await s.commit('b.txt', 'one\r\ntwo\r\n');
  expect(await s.stored('b.txt')).toBe('one\ntwo\n');
  // An editor of Windows wrote it again, and nothing is changed for Git.
  await writeFile(join(s.cwd, 'b.txt'), 'one\r\ntwo\r\n');
  expect(await s.status()).toBe('');
  expect(await s.checkout('b.txt')).toBe('one\r\ntwo\r\n');
});

it('R5111: the person and the repository are stronger than the computer', async () => {
  const s = await installed(INSTALLED);
  await appendFile(s.config, '\n[core]\nautocrlf = false\n');
  await s.commit('b.txt', 'one\r\n');
  expect(await s.stored('b.txt')).toBe('one\r\n');
  await writeFile(s.config, (await readFile(s.config, 'utf8')).replace('autocrlf = false', ''));
  await writeFile(join(s.root, '.gitconfig'), '[core]\nautocrlf = false\n');
  await s.commit('c.txt', 'one\r\n');
  expect(await s.stored('c.txt')).toBe('one\r\n');
});

it('R5111: takes the ends of lines and the trust of TLS from there, and nothing else', async () => {
  const s = await installed(INSTALLED);
  await s.status();
  await s.status();
  const asked = s.calls.filter(([, args]) => args.includes('--system'));
  expect(asked).toHaveLength(1);
  const last = s.calls.at(-1)!;
  const given = last[1].filter((_, at) => last[1][at - 1] === '-c');
  expect(given).toEqual(
    expect.arrayContaining([
      'core.autocrlf=true',
      'http.sslbackend=openssl',
      'http.sslcainfo=C:/Program Files/Git/mingw64/etc/ssl/certs/ca-bundle.crt',
    ]),
  );
  expect(given.join('\n')).not.toMatch(/marker|manager|proxy\.invalid|fscache/);
  for (const [, args, { env }] of s.calls)
    expect('GIT_CONFIG_NOSYSTEM' in env).toBe(!args.includes('--system'));
});

it('R5111: a computer without the file, or with one that is no configuration, changes nothing', async () => {
  for (const text of [null, 'no configuration [']) {
    const s = await installed(text ?? '');
    if (text === null) s.deps.env = { ...s.deps.env, GIT_CONFIG_SYSTEM: join(s.root, 'absent') };
    await s.commit('b.txt', 'one\r\n');
    expect(await s.stored('b.txt')).toBe('one\r\n');
  }
});
