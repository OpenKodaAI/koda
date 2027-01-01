import { lstat } from 'node:fs/promises';
import * as z from 'zod';
import { refused, validate } from './arguments';
import {
  assertBinding,
  workspacePaths,
  type Execute,
  type Execution,
  type ProjectGitDeps,
} from './process';
import type { Setting } from './registry';

const files = z.array(z.string().min(1)).max(500000);
const branch = z.string().regex(/^refs\/heads\/[^\r\n]+$/);

const ownSetting =
  /^lfs\.(?:(?:push)?url|repositoryformatversion|fetch(?:in|ex)clude|.+\.(?:access|locksverify))$/i;

/**
 * Options that give files the content already stored in this repository. An absent object keeps
 * its pointer: the only endpoint left is a port that cannot listen, so nothing is downloaded.
 * A repository that names its own transfer program, proxy or option gets pointers alone.
 */
export function storedContent(settings: Setting[], [cmd, action]: readonly string[]) {
  const writes =
    cmd === 'restore' ||
    cmd === 'stash' ||
    cmd === 'switch' ||
    (cmd === 'worktree' && action === 'add');
  if (
    !writes ||
    !settings.some((s) => !s.local && /^filter\.lfs\.(?:process|smudge)$/i.test(s.key))
  )
    return;
  if (
    settings.some(
      (s) => s.local && /^(?:lfs|git-lfs|http)\./i.test(s.key) && !ownSetting.test(s.key),
    )
  )
    return;
  return [
    'lfs.url=http://127.0.0.1:0/',
    'lfs.skipDownloadErrors=true',
    'lfs.transfer.maxRetries=1',
  ];
}

async function sourceRef(exec: Execute, refspec: string, overrides: string[]) {
  const source = refspec.split(':')[0]!;
  validate(source, 'ref');
  const { stdout } = await exec(
    ['rev-parse', '--symbolic-full-name', '--verify', '--end-of-options', source],
    { overrides },
  );
  return stdout.toString().trim();
}
async function tracked(exec: Execute, ref: string, overrides: string[]) {
  const result = await exec(['ls-tree', '-r', '-z', '--name-only', '--end-of-options', ref], {
    overrides,
  });
  const names = result.stdout.toString().split('\0');
  if (names.pop() !== '' || !files.safeParse(names).success) throw refused();
  const attrs = names.filter((name) => /(^|\/)\.gitattributes$/.test(name));
  if (attrs.length > 512) throw refused();
  for (const name of attrs) {
    const { stdout } = await exec(['cat-file', 'blob', ref + ':' + name], { overrides });
    if (/(?:^|\s)filter=lfs(?:\s|$)/m.test(stdout.toString())) return true;
  }
  return false;
}
function checkValue(url: URL, key: string, value: string) {
  if (key === 'lfs.repositoryformatversion' && value === '0') return;
  const base = url.href.replace(/\/$/, '').replace(/\.git$/, '');
  const endpoints = [base + '.git/info/lfs', base + '/info/lfs'];
  for (const endpoint of endpoints) {
    if (key === 'lfs.' + endpoint + '.access' && /^(?:basic|none)$/i.test(value)) return;
    if (key === 'lfs.' + endpoint + '.locksverify' && /^(?:true|false)$/i.test(value)) return;
  }
  if (
    !/^(?:lfs\.(?:push)?url|remote\..+\.lfs(?:push)?url)$/i.test(key) ||
    !endpoints.includes(value)
  )
    throw refused();
}
async function checkFile(exec: Execute, url: URL, args: string[], overrides: string[]) {
  const { stdout } = await exec(['config', '--no-includes', '-z', '--list', ...args], {
    overrides,
  });
  const entries = stdout.toString().split('\0');
  if (entries.pop() !== '' || entries.length > 128) throw refused();
  for (const item of entries) {
    const field = z
      .string()
      .regex(/^[^\n]+\n[^\n]*$/)
      .safeParse(item);
    if (!field.success) throw refused();
    const [key, value] = field.data.split('\n');
    checkValue(url, key!, value!);
  }
}
async function configFile(d: ProjectGitDeps, cwd: string) {
  assertBinding(d);
  const path = workspacePaths(d.workspace).join(cwd, '.lfsconfig');
  if (d.hostId !== undefined) return d.workspace.lstat(path);
  const stat = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw refused();
  });
  return stat && { kind: stat.isFile() ? 'file' : 'other', size: stat.size };
}

async function checkEndpoint(
  d: ProjectGitDeps,
  exec: Execute,
  settings: Setting[],
  cwd: string,
  url: URL,
  ref: string,
  overrides: string[],
) {
  const config = await configFile(d, cwd);
  if (config) {
    if (config.kind !== 'file' || config.size > 65536) throw refused();
    await checkFile(exec, url, ['--file', '.lfsconfig'], overrides);
  }
  for (const source of new Set([':', 'HEAD:', ref + ':'])) {
    const { exitCode } = await exec(['cat-file', '-e', source + '.lfsconfig'], {
      exit: [0, 1, 128],
      overrides,
    });
    if (exitCode === 0) await checkFile(exec, url, ['--blob', source + '.lfsconfig'], overrides);
  }
  for (const { key, value } of settings) {
    if (/^alias\.lfs$/i.test(key)) throw refused();
    if (/^(?:lfs\.|remote\..+\.lfs|git-lfs\.)/i.test(key)) checkValue(url, key, value);
  }
}
export async function lfsUpload(
  d: ProjectGitDeps,
  exec: Execute,
  settings: Setting[],
  cwd: string,
  url: URL,
  remote: string,
  refspec: string,
  overrides: string[],
  credentialEnv?: Execution['credentialEnv'],
) {
  const probe = overrides.filter((v) => !v.startsWith('credential.helper='));
  const ref = await sourceRef(exec, refspec, probe);
  if (!(await tracked(exec, ref || refspec.split(':')[0]!, probe))) return;
  if (!branch.safeParse(ref).success) throw refused();
  await checkEndpoint(d, exec, settings, cwd, url, ref, probe);
  await exec(['lfs', 'push', '--', remote, ref], {
    overrides,
    protocol: url.protocol === 'https:' ? 'https' : 'ssh',
    credentialEnv,
  });
}
