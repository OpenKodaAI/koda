import { execFile, spawn } from 'node:child_process';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';

export async function fillGitCredential(
  helperPath: string,
  host: string,
  path: string,
  protocol = 'https',
) {
  const child = spawn(
    'git',
    [
      '-c',
      'credential.helper=',
      '-c',
      'credential.useHttpPath=true',
      '-c',
      'credential.helper=' + helperPath.replaceAll('\\', '/').replaceAll(' ', '\\ '),
      'credential',
      'fill',
    ],
    {
      cwd: dirname(helperPath),
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
        GIT_TERMINAL_PROMPT: '0',
      },
      stdio: ['pipe', 'pipe', 'ignore'],
    },
  );
  let output = '';
  child.stdout.on('data', (chunk) => {
    output += String(chunk);
  });
  child.stdin.end('protocol=' + protocol + '\nhost=' + host + '\npath=' + path + '\n\n');
  return new Promise<string>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', () => resolve(output));
  });
}

/** Do not inherit the caller's repository, hooks or Git configuration in disposable repositories. */
export async function fixtureGit(root: string) {
  const config = join(dirname(root), 'empty-git-config');
  await writeFile(config, '', { mode: 0o600, flag: 'wx' });
  return async (...args: string[]) => {
    const { stdout } = await promisify(execFile)('git', ['-C', root, ...args], {
      windowsHide: true,
      env: {
        PATH: process.env['PATH'],
        LC_ALL: 'C',
        HOME: root,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: config,
        GIT_TERMINAL_PROMPT: '0',
      },
    });
    return stdout;
  };
}

export async function checkoutFixture(directory: string, format: 'sha1' | 'sha256') {
  const root = join(await realpath(directory), 'repo');
  await mkdir(root);
  const run = await fixtureGit(root);
  const git = async (...args: string[]) => (await run(...args)).trim();
  await git('init', '-b', 'main', '--object-format=' + format);
  await git('config', 'user.name', 'Tester');
  await git('config', 'user.email', 'test@example.invalid');
  await writeFile(join(root, 'a.md'), 'base\n');
  await git('add', '--', 'a.md');
  await git('commit', '-m', 'base');
  return { root, git };
}

export async function writeExactDiff({
  root,
  git,
}: Awaited<ReturnType<typeof checkoutFixture>>): Promise<void> {
  const file = join(root, 'a.md');
  const size = 1024 * 1024;
  const rows = ('a'.repeat(1023) + '\n').repeat(1022);
  // The checkout helper trims Git's final LF. Include it and the actual headers in the MiB.
  const bytes = async () =>
    Buffer.byteLength(
      await git(
        'diff',
        '--no-ext-diff',
        '--no-textconv',
        '--no-color',
        '--find-renames',
        '-z',
        '--unified=3',
        '--',
        'a.md',
      ),
    ) + 1;
  await writeFile(file, rows);
  const padding = size - (await bytes());
  await writeFile(file, 'a'.repeat(padding) + rows);
  if ((await bytes()) !== size) throw new Error('Expected an exact 1 MiB Git patch');
}
