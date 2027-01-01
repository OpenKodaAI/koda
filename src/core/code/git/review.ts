import { createHash } from 'node:crypto';
import type { posix } from 'node:path';
import * as z from 'zod';
import type { TrustPreview } from '@koda/contracts/entities/code';
import { KodaError } from '../../kernel';
import { isWithin } from '../../workspace';
import { workspacePaths, type Execute, type ProjectGitDeps } from './process';
import { configFiles, type ConfigFiles } from './config-files';
import { classification, commitHook, type Setting } from './registry';

const denied = () => new KodaError('code.path_denied');
const scope = z.enum(['system', 'global', 'local', 'worktree', 'command']);
const item = z.tuple([scope, z.string(), z.string().min(1)]);
const maxEntries = 5000;
const maxHookBytes = 8 * 1024 * 1024;
type Entries = TrustPreview['entries'];

export async function configuration(exec: Execute) {
  const { stdout } = await exec([
    'config',
    '--list',
    '--show-scope',
    '--show-origin',
    '--includes',
    '-z',
  ]);
  const fields = stdout.toString().split('\0');
  if (fields.pop() !== '' || fields.length % 3 !== 0 || fields.length > 3 * maxEntries)
    throw denied();
  const settings: Setting[] = [];
  for (let n = 0; n < fields.length; n += 3) {
    const parsed = item.safeParse(fields.slice(n, n + 3));
    if (!parsed.success) throw denied();
    const [scope, origin, pair] = parsed.data;
    if (scope === 'command') continue;
    const sep = pair.indexOf('\n');
    const key = sep < 0 ? pair : pair.slice(0, sep);
    if (key.length > 4096 || /[\p{Cc}�]/u.test(key)) throw denied();
    settings.push({
      key,
      value: sep < 0 ? '' : pair.slice(sep + 1),
      origin,
      local: scope === 'local' || scope === 'worktree',
    });
  }
  return settings;
}
function display({ key, value }: Setting) {
  if (/^(?:true|false|yes|no|on|off)$/i.test(value)) return value;
  if (/^hook\..+\.event$/i.test(key) && commitHook.test(value)) return value;
  return '[redacted]';
}
function label(key: string) {
  if (/[:@?%\\\s]/u.test(key))
    return key.split('.')[0] + '.[redacted].' + key.slice(key.lastIndexOf('.') + 1);
  return key;
}
async function hookFiles(
  { files: at, relative, join }: ConfigFiles & Pick<typeof posix, 'relative' | 'join'>,
  folder: string,
  roots: string[],
) {
  const stat = await at.lstat(folder);
  if (!stat) return [];
  if (
    stat.kind !== 'dir' ||
    !roots.some((root) => isWithin(folder, root)) ||
    relative(folder, await at.realpath(folder)) !== ''
  )
    throw denied();
  const files = (await at.readNames(folder)).sort();
  if (files.length > maxEntries) throw denied();
  const found = await Promise.all(files.map((name) => at.lstat(join(folder, name))));
  if (found.some((stat) => !stat || stat.kind === 'symlink')) throw denied();
  if (found.reduce((sum, stat) => sum + (stat?.kind === 'file' ? stat.size : 0), 0) > maxHookBytes)
    throw denied();
  const hooks = [];
  // A host answers each question over the network, so eight are asked at once.
  for (let i = 0; i < files.length; i += 8)
    hooks.push(
      ...(await Promise.all(
        files.slice(i, i + 8).map(async (name, n) => {
          const stat = found[i + n];
          if (stat?.kind !== 'file') return [];
          const digest = createHash('sha256').update(await at.readFile(join(folder, name)));
          return [{ name, mode: stat.mode, digest: digest.digest('hex') }];
        }),
      )),
    );
  return hooks.flat();
}
/** Git LFS writes this key the first time it runs in a repository, which Koda's own calls can be. */
const addedByLfs = ({ key, value }: Setting) =>
  key === 'lfs.repositoryformatversion' && value === '0';
export async function review(d: ProjectGitDeps, cwd: string, settings: Setting[]) {
  const { dirname, join, relative, resolve } = workspacePaths(d.workspace);
  const at = { files: configFiles(d), relative, join };
  const local = settings.filter((s) => s.local && !addedByLfs(s));
  const entries: Entries = [];
  const hash = createHash('sha256');
  const observations: [string, string][] = [];
  function record(name: string, serialized: string) {
    hash.update(serialized);
    observations.push([name, createHash('sha256').update(serialized).digest('hex')]);
  }
  const config = local.find((s) => s.origin.startsWith('file:') && s.origin.endsWith('/config'));
  const common = config ? dirname(resolve(cwd, config.origin.slice(5))) : join(cwd, '.git');
  for (const s of local) {
    const name = label(s.key);
    record(
      name,
      JSON.stringify([relative(common, resolve(cwd, s.origin.slice(5))), s.key, s.value]),
    );
    if (classification(s.key)) entries.push({ kind: 'config', name, display: display(s) });
  }
  const configured = local.findLast((s) => s.key === 'core.hookspath')?.value;
  const directory = configured ? resolve(cwd, configured) : join(common, 'hooks');
  const named = local.some((s) => /^hook\..+\.event$/.test(s.key) && commitHook.test(s.value));
  let hooksPath = named ? directory : undefined;
  for (const folder of new Set([directory, join(cwd, '.husky')])) {
    const hooks = await hookFiles(at, folder, [cwd, common]);
    for (const hook of hooks) {
      record(
        hook.name,
        JSON.stringify([relative(folder === directory ? common : cwd, folder), hook]),
      );
      entries.push({ kind: 'hook', name: hook.name, display: hook.digest });
      if (
        commitHook.test(hook.name) &&
        (d.workspace.platform === 'win32' || (hook.mode & 0o111) !== 0) &&
        (folder === directory || (!hooksPath && !configured))
      )
        hooksPath = folder;
    }
  }
  if (entries.length > maxEntries) throw denied();
  return {
    gitConfigHash: hash.digest('hex'),
    entries,
    hooksPath,
    ...(observations.length <= maxEntries ? { observations } : {}),
  };
}
