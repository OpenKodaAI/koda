import { migratedTestDb } from '../../db/testing';
import { access, appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { setup } from './testing';
const markers = [
  'core.fsmonitor',
  'core.sshcommand',
  'core.pager',
  'pager.status',
  'core.editor',
  'sequence.editor',
  'core.alternaterefscommand',
  'core.askpass',
  'credential.helper',
  'credential.https://fake.example.helper',
  'diff.external',
  'diff.X.command',
  'diff.X.textconv',
  'filter.X.clean',
  'filter.X.smudge',
  'filter.X.process',
  'merge.X.driver',
  'gpg.program',
  'gpg.ssh.program',
  'gpg.x509.program',
  'gpg.ssh.defaultkeycommand',
  'gpg.openpgp.program',
  'hook.Example.command',
];
function setting(key: string) {
  const [section, ...rest] = key.split('.');
  const option = rest.pop()!;
  const subsection = rest.length ? ' "' + rest.join('.') + '"' : '';
  return '\n[' + section + subsection + ']\n' + option + ' = "touch marker"\n';
}
describe.each(['sha1', 'sha256'] as const)('%s', (format) => {
  it.each(markers)('L08 AC 23, L20 AC 3: %s inert in both trust states', async (key) => {
    const { config, run, cwd, inspect, commit } = await setup(format, migratedTestDb());
    await appendFile(config, setting(key));
    await writeFile(join(cwd, '.gitattributes'), '*.txt filter=X merge=X diff=X\n');
    await commit('file.txt', 'one\n');
    await writeFile(join(cwd, 'file.txt'), 'two\n');
    const { gitConfigHash, entries } = await inspect();
    expect(entries.some((e) => e.kind === 'config')).toBe(true);
    for (const input of [{}, { trustedHash: gitConfigHash }]) {
      await run(['status', '--porcelain'], input);
      expect((await run(['diff', '--', 'file.txt'], input)).stdout.toString()).toContain('+two');
      await run(['log', '-1', '-p'], input);
      await run(['commit', '--allow-empty', '-m', 'empty'], input);
    }
    await expect(access(join(cwd, 'marker'))).rejects.toThrow();
  });
  it('L08 AC 42: untrusted conflict uses built-in text merge, trusted driver requires confinement', async () => {
    const { run, cwd, config, commit, inspect, calls } = await setup(format, migratedTestDb());
    await appendFile(config, setting('merge.X.driver'));
    await writeFile(join(cwd, '.gitattributes'), '*.txt merge=X\n');
    await commit('file.txt', 'one\n');
    await writeFile(join(cwd, 'file.txt'), 'stashed\n');
    await run(['stash', 'push']);
    await commit('file.txt', 'conflicting\n');
    await expect(run(['stash', 'pop'])).rejects.toMatchObject({ code: 'git.stash_conflict' });
    expect(await readFile(join(cwd, 'file.txt'), 'utf8')).toContain('<'.repeat(7));
    const { gitConfigHash } = await inspect();
    await expect(run(['stash', 'pop'], { trustedHash: gitConfigHash })).rejects.toMatchObject({
      code: 'guardrail.denied',
    });
    expect(calls.at(-1)?.[2].sandboxed).toBe(true);
    await expect(access(join(cwd, 'marker'))).rejects.toThrow();
  });
  it('L08 AC 23, L20 AC 3: explicit commit hooks require trust and sandbox; a missing profile fails closed', async () => {
    const { cwd, calls, inspect, run } = await setup(format, migratedTestDb());
    const hooks = join(cwd, '.git/hooks');
    await mkdir(hooks, { recursive: true });
    await writeFile(join(hooks, 'pre-commit'), '#!/bin/sh\ntouch marker\n', { mode: 0o755 });
    const { gitConfigHash } = await inspect();
    const argv = ['commit', '--allow-empty', '-m', 'fixture'] as const;
    await expect(run(argv, { runHooks: true })).rejects.toMatchObject({ code: 'code.untrusted' });
    await run(argv, { trustedHash: gitConfigHash, runHooks: false });
    await expect(run(argv, { trustedHash: gitConfigHash, runHooks: true })).rejects.toMatchObject({
      code: 'guardrail.denied',
    });
    expect(calls.at(-1)?.[1]).toContain('core.hooksPath=' + hooks);
    expect(calls.at(-1)?.[2].sandboxed).toBe(true);
    await expect(access(join(cwd, 'marker'))).rejects.toThrow();
  });
});

describe.each(['sha1', 'sha256'] as const)('%s approved executor', (format) => {
  it('L08 AC 23, L08 AC 42: the reviewed hook and driver require execute before a process can start', async () => {
    const { cwd, config, inspect, calls, run } = await setup(format, migratedTestDb());
    expect((await inspect()).programs).toEqual({ commitHooks: false, mergeDriver: false });
    await appendFile(config, setting('merge.X.driver'));
    const hooks = join(cwd, '.git/hooks');
    await mkdir(hooks, { recursive: true });
    await writeFile(join(hooks, 'pre-commit'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    const { gitConfigHash: trustedHash, programs } = await inspect();
    expect(programs).toEqual({ commitHooks: true, mergeDriver: true });
    const agent = { runId: 'run_one', stepId: 'stp_one', execute: false, check() {} };
    for (const argv of [
      ['commit', '-F', '-'],
      ['stash', 'pop'],
    ] as const)
      await expect(
        run(argv, { trustedHash, agent, runHooks: argv[0] === 'commit' }),
      ).rejects.toMatchObject({ code: 'guardrail.denied' });
    await expect(run(['status'], { agent })).rejects.toMatchObject({ code: 'code.untrusted' });
    await appendFile(config, setting('merge.Y.driver'));
    await expect(run(['status'], { agent, trustedHash })).rejects.toMatchObject({
      code: 'code.git_config_changed',
    });
    expect(
      calls.some(([, a]) => a.includes('commit') || a.includes('stash') || a.includes('status')),
    ).toBe(false);
  });
});
