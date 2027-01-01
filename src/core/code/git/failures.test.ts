import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { gitFailure } from './failures';
import { setup } from './testing';
import { fetch, transfers } from './transfer-fixture';

const network = transfers((format) => setup(format, migratedTestDb()));

const local = { cmd: 'add' };
const ssh = { cmd: 'fetch', protocol: 'ssh' } as const;
const https = { cmd: 'fetch', protocol: 'https' } as const;

describe('L20 §6 / R4087: what a failed Git command reports', () => {
  it.each([
    // The words after the first colon come from Git 2.39 to 2.56 and from OpenSSH, which is not translated.
    [local, "fatal: Unable to create '/r/.git/index.lock': File exists.", 'git.index_locked'],
    [
      local,
      'fatal: not a git repository (or any of the parent directories): .git',
      'git.not_a_repository',
    ],
    [
      local,
      'error: open("a"): Permission denied\nfatal: adding files failed',
      'git.command_failed',
    ],
    [local, '', 'git.command_failed'],
    [
      ssh,
      'git@h: Permission denied (publickey).\nfatal: Could not read from remote',
      'git.ssh_auth_failed',
    ],
    [
      ssh,
      'Host key verification failed.\nfatal: Could not read from remote',
      'git.ssh_auth_failed',
    ],
    [ssh, 'ssh: Could not resolve hostname h: Name or service not known', 'git.network'],
    [ssh, 'ssh: connect to host h port 22: Connection timed out', 'git.network'],
    [ssh, "fatal: couldn't find remote ref topic", 'git.ref_not_found'],
    [ssh, '', 'git.ssh_auth_failed'],
    [{ ...ssh, killed: true }, '', 'git.network'],
    [
      { cmd: 'stash', restoring: true },
      "fatal: Unable to create '/r/.git/index.lock': File exists.",
      'git.index_locked',
    ],
    [{ cmd: 'stash', restoring: true }, '', 'git.stash_conflict'],
    [{ cmd: 'rev-parse' }, 'fatal: ambiguous argument', 'git.ref_not_found'],
    [{ cmd: 'commit' }, '', 'git.nothing_staged'],
    [
      { cmd: 'commit' },
      'error: Committing is not possible because you have unmerged files.',
      'git.command_failed',
    ],
    [{ cmd: 'commit', signed: true }, 'error: gpg failed to sign the data', 'git.signing_failed'],
    [
      { cmd: 'commit', signed: true, hooks: true },
      'fatal: failed to write commit object',
      'git.signing_failed',
    ],
    [{ cmd: 'commit', signed: true, hooks: true }, 'lint failed', 'git.hook_failed'],
    [https, "fatal: Authentication failed for 'https://h/o/r/'", 'git.auth_failed'],
    [
      https,
      "fatal: could not read Username for 'https://h': terminal prompts disabled",
      'git.auth_failed',
    ],
    [
      https,
      "fatal: unable to access 'https://h/': The requested URL returned error: 403",
      'git.auth_failed',
    ],
    [https, "fatal: unable to access 'https://h/': Could not resolve host: h", 'git.network'],
    [https, "fatal: couldn't find remote ref topic", 'git.ref_not_found'],
    [{ ...https, cmd: 'clone' }, "fatal: could not create work tree dir 'x'", 'git.clone_failed'],
    [
      { ...https, cmd: 'clone' },
      "fatal: Authentication failed for 'https://h/'",
      'git.auth_failed',
    ],
  ])('%o %s', (command, text, code) => {
    expect(gitFailure({ ...command, text }).code).toBe(code);
  });

  it('never repeats what Git wrote, except the output of a hook', () => {
    const text = '\u001b[31mlint failed\u001b[0m: a.ts\n' + 'x'.repeat(5000) + '\nfix it\u0007';
    const error = gitFailure({ cmd: 'commit', hooks: true, text });
    expect(error.code).toBe('git.hook_failed');
    const output = String(error.messageRef.params?.output);
    expect(output.length).toBeLessThanOrEqual(2000);
    expect(output.endsWith('\nfix it')).toBe(true);
    expect(gitFailure({ cmd: 'commit', hooks: true, text, agent: true }).toJSON().message).toEqual({
      key: 'git.hook_failed',
    });
    expect(JSON.stringify(gitFailure({ ...https, text: 'fatal: secret-value' }))).not.toContain(
      'secret-value',
    );
  });
});

describe.each(['sha1', 'sha256'] as const)('%s', (format) => {
  it('L20 §5.1 / R4088: a locked index is named, and the lock stays for the user to remove', async () => {
    const { cwd, run } = await setup(format, migratedTestDb());
    await writeFile(join(cwd, 'a'), 'a');
    await writeFile(join(cwd, '.git/index.lock'), '');
    await expect(run(['add', '--', 'a'])).rejects.toMatchObject({ code: 'git.index_locked' });
    await expect(run(['add', '--', 'a'])).rejects.toMatchObject({ code: 'git.index_locked' });
  });
  it('L20 §6 / R4087: another failure does not claim that the project is not a repository', async () => {
    const { run, root } = await setup(format, migratedTestDb());
    await expect(run(['add', '--', 'missing'])).rejects.toMatchObject({
      code: 'git.command_failed',
    });
    await expect(run(['status', '--porcelain'], { cwd: root })).rejects.toMatchObject({
      code: 'git.not_a_repository',
    });
  });
});

it.each(['git@forge.invalid:org/repo', 'https://forge.invalid:8443/org/repo.git'])(
  'L20 §5.1 / R4086: a transfer over %s may take the full two minutes',
  async (remote) => {
    const { run, operations } = await network('sha1', remote);
    await run(fetch, { transfer: { direction: 'fetch', remote: 'origin' } });
    expect(operations[0]?.[2].timeoutMs).toBe(120_000);
  },
);
