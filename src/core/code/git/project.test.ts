import { migratedTestDb } from '../../db/testing';
import { appendFile, writeFile, access, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { setup } from './testing';
describe.each(['sha1', 'sha256'] as const)('%s', (format) => {
  it('L20 §5.1 / L09 §5.11: derive only HTTPS and SSH destinations covered by the local review', async () => {
    const { config, inspect } = await setup(format, migratedTestDb());
    await appendFile(
      config,
      '\n[remote "origin"]\nurl = https://read.example/o/r\npushurl = git@write.example:o/r\n[remote "mirror"]\nurl = ssh://git@read.example/o/r\n[remote "disk"]\nurl = ../disk\n',
    );
    const before = await inspect();
    expect(before.remoteHosts).toEqual(['read.example', 'write.example']);
    await appendFile(config, '\n[remote "new"]\nurl = https://other.example/o/r\n');
    const after = await inspect();
    expect(after.gitConfigHash).not.toEqual(before.gitConfigHash);
    expect(after.remoteHosts).toContain('other.example');
  });

  it('L20 AC 1, 2, 3, L28 AC 11: real commits, literal paths, local driver and hook markers never run during passive calls', async () => {
    const { run, calls, config, cwd, commit, inspect, client } = await setup(
      format,
      migratedTestDb(),
    );
    await appendFile(
      config,
      '\n[core]\nfsmonitor = touch marker\n[diff "X"]\ntextconv = touch marker\n[filter "X"]\nclean = touch marker\nsmudge = touch marker\n[hook "test"]\ncommand = touch marker\nevent = pre-commit\n[commit]\ngpgSign = true\n[gpg]\nprogram = touch marker\n',
    );
    await writeFile(join(cwd, '.gitattributes'), '*.txt filter=X diff=X\n');
    await writeFile(join(cwd, '.git/hooks-test'), 'noop');
    await writeFile(join(cwd, 'file2.txt'), 'unrelated');
    const file = process.platform === 'win32' ? 'file.txt' : 'file*.txt';
    await commit(file, 'hello');
    const { gitConfigHash } = await inspect();
    for (const input of [{}, { trustedHash: gitConfigHash }]) {
      await writeFile(join(cwd, file), 'edited');
      const result = await run(['status', '--porcelain'], input);
      expect(result.stdout.toString()).toContain('?? file2.txt');
      expect((await run(['diff', '--', file], input)).stdout.toString()).toContain('+edited');
      const sha = (await run(['log', '-1', '--format=%H'], input)).stdout.toString().trim();
      expect(client.oid(sha, format)).toBe(sha);
    }
    await expect(access(join(cwd, 'marker'))).rejects.toThrow();
    for (const [exe, argv, opts] of calls) {
      expect(exe).toBe('git');
      expect(argv).toEqual(
        expect.arrayContaining([
          '--literal-pathspecs',
          'core.fsmonitor=false',
          'core.hooksPath=/dev/null',
          'credential.helper=',
          'protocol.ext.allow=never',
        ]),
      );
      expect(opts.env).not.toHaveProperty('SSH_AUTH_SOCK');
    }
  });
  it('L20 AC 25: included settings and hook edits invalidate trust before mutation', async () => {
    const { config, cwd, inspect, run } = await setup(format, migratedTestDb());
    await appendFile(config, '\n[include]\npath = extra\n[core]\nhooksPath = .custom\n');
    const included = join(cwd, '.git/extra');
    await writeFile(included, '[http]\nproxy = sensitive\n');
    const { mkdir } = await import('node:fs/promises');
    await mkdir(join(cwd, '.custom'));
    const hook = join(cwd, '.custom/pre-commit');
    await writeFile(hook, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const a = await inspect();
    expect(a.entries.map((e) => e.name)).toEqual(
      expect.arrayContaining(['core.hookspath', 'http.proxy', 'include.path', 'pre-commit']),
    );
    expect(JSON.stringify(a)).not.toContain('sensitive');
    await appendFile(hook, '# edit\n');
    const b = await inspect();
    expect(b.gitConfigHash).not.toBe(a.gitConfigHash);
    const first = new Map(a.observations);
    expect(first.get('pre-commit')).toMatch(/^[0-9a-f]{64}$/);
    expect(new Map(b.observations).get('pre-commit')).not.toBe(first.get('pre-commit'));
    expect(first.get('http.proxy')).toMatch(/^[0-9a-f]{64}$/);
    await appendFile(included, '[http]\nproxy = changed\n');
    const revised = await inspect();
    await writeFile(included, '[http]\nproxy = sensitive\n');
    expect(new Map(revised.observations).get('http.proxy')).not.toBe(first.get('http.proxy'));
    expect(revised.observations?.filter(([key]) => key === 'http.proxy')).toHaveLength(2);
    await appendFile(included, '[core]\naskPass = changed\n');
    for (const argv of [
      ['commit', '--allow-empty', '-m', 'test'],
      ['push', '--end-of-options', 'origin', 'main'],
      ['fetch', '--end-of-options', 'origin'],
    ] as const) {
      const direction = argv[0];
      await expect(
        run(argv, {
          trustedHash: b.gitConfigHash,
          ...(direction === 'commit' ? {} : { transfer: { direction, remote: 'origin' } }),
        }),
      ).rejects.toMatchObject({ code: 'code.git_config_changed' });
    }
  });
  it('L20 AC 2: only the NUL-delimited ignore query omits the literal pathspec option', async () => {
    const { run, calls, cwd, commit } = await setup(format, migratedTestDb());
    await commit('tracked.txt', 'original');
    await writeFile(join(cwd, '.gitignore'), '*.txt\n');
    const result = await run(['check-ignore', '--stdin', '-z'], {
      stdin: Buffer.from('tracked.txt\0absent.txt\0new.md\0'),
    });
    expect(result.stdout.toString()).toBe('absent.txt\0');
    for (const [, argv] of calls) {
      if (argv.includes('check-ignore')) {
        expect(argv.slice(-3)).toEqual(['check-ignore', '--stdin', '-z']);
        expect(argv).not.toContain('--literal-pathspecs');
        expect(argv).toContain('core.hooksPath=/dev/null');
      } else expect(argv).toContain('--literal-pathspecs');
    }
  });

  it('L20 AC 2: alternate index cannot modify the user index', async () => {
    const { run, cwd, commit, root } = await setup(format, migratedTestDb());
    await commit('one', 'one');
    const index = join(cwd, '.git/index');
    const before = await readFile(index);
    const indexFile = join(root, 'new.index');
    await run(['read-tree', 'HEAD'], { indexFile });
    await writeFile(join(cwd, 'one'), 'two');
    await run(['add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'], {
      indexFile,
      stdin: Buffer.from('one\0'),
    });
    expect(await readFile(index)).toEqual(before);
    expect(await readFile(indexFile)).not.toEqual(before);
  });
});

describe.each(['sha1', 'sha256'] as const)('worktree %s', (format) => {
  it('L20 AC 1, 2, 25: a linked checkout shares reviewed common configuration', async () => {
    const { commit, root, inspect, client, signal, run } = await setup(format, migratedTestDb());
    await commit('one', 'one');
    const oid = client.oid(
      (await run(['rev-parse', '--verify', '--quiet', '--end-of-options', 'HEAD^{commit}'])).stdout
        .toString()
        .trim(),
      format,
    );
    const trustedHash = (await inspect()).gitConfigHash;
    const linked = join(root, 'linked');
    await run(['worktree', 'add', '-b', 'test', '--end-of-options', linked, oid]);
    expect((await client.inspect(linked, signal)).gitConfigHash).toBe(trustedHash);
    expect((await run(['status', '--porcelain'], { cwd: linked })).stdout.length).toBe(0);
    await run(['worktree', 'remove', '--end-of-options', linked]);
  });
  it('L20 AC 3: signing pins the global program and identity, overriding repository programs', async () => {
    const { root, run, calls, config, kernel } = await setup(format, migratedTestDb());
    const path = join(root, 'synthetic-signer').replaceAll('\\', '/');
    await writeFile(
      join(root, '.gitconfig'),
      '[gpg]\nprogram = "' + path + '"\n[gpg "ssh"]\nprogram = "' + path + '"\n',
    );
    await appendFile(config, '[gpg]\nprogram=untrusted\n[gpg "ssh"]\nprogram=untrusted\n');
    for (const kind of ['gpg', 'ssh'] as const) {
      const identity = {
        id: kernel.ids.next('gpr'),
        provider: 'local' as const,
        label: 'fixture',
        authorName: 'User',
        authorEmail: 'user@local.invalid',
        isDefault: false,
        accountState: 'local' as const,
        signing: { kind, key: 'fixture' },
      };
      await expect(
        run(['commit', '--allow-empty', '-m', 'fixture'], { identity }),
      ).rejects.toMatchObject({ code: 'git.signing_failed' });
      const [, argv, opts] = calls.at(-1)!;
      expect(argv).not.toContain('gpg.program=untrusted');
      expect(argv).toContain((kind === 'ssh' ? 'gpg.ssh.program=' : 'gpg.program=') + path);
      expect(opts.env.GIT_AUTHOR_NAME).toBe('User');
      expect(!!opts.env.SSH_AUTH_SOCK).toBe(kind === 'ssh');
    }
  });
});

it.skipIf(process.platform === 'win32').each(['sha1', 'sha256'] as const)(
  'L20 AC 6: verify a signed %s commit with an isolated SSH signer',
  async (format) => {
    const { root, cwd, config, run, kernel, deps, git, signal } = await setup(
      format,
      migratedTestDb(),
    );
    const key = join(root, 'signer');
    const allowed = join(root, 'allowed');
    const env = { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: root, GIT_ALLOW_PROTOCOL: '' };
    const generated = await deps.workspace.exec(
      'ssh-keygen',
      ['-q', '-t', 'ed25519', '-C', 'fixture', '-N', '', '-f', key],
      { owner: 'git', cwd: root, signal, timeoutMs: 5000, env },
    );
    expect((await generated.exited).exitCode).toBe(0);
    await writeFile(allowed, 'user@local.invalid ' + (await readFile(key + '.pub', 'utf8')));
    await appendFile(config, '[gpg "ssh"]\nprogram = untrusted\n');
    const before = await readFile(config);
    const identity = {
      id: kernel.ids.next('gpr'),
      provider: 'local' as const,
      label: 'fixture',
      authorName: 'User',
      authorEmail: 'user@local.invalid',
      isDefault: false,
      accountState: 'local' as const,
      signing: { kind: 'ssh' as const, key },
    };
    await run(['commit', '--allow-empty', '-m', 'signed'], { identity });
    expect((await run(['log', '-1', '--format=%an <%ae>'])).stdout.toString().trim()).toBe(
      'User <user@local.invalid>',
    );
    expect(await readFile(config)).toEqual(before);
    await git.run(
      [
        '--git-dir=' + join(cwd, '.git'),
        '-c',
        'gpg.ssh.allowedSignersFile=' + allowed,
        'verify-commit',
        'HEAD',
      ],
      1024,
    );
  },
);
