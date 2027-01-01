import { KodaError } from '../../kernel';
import type { AgentCheckout } from './agent-scope';
import { contained, hash, inGroups } from './shared';

export function names(data: string) {
  return [...new Set(data.split('\0').filter(Boolean))];
}

export async function indexState({ run }: AgentCheckout) {
  return hash((await run(['ls-files', '--stage', '-z'])).data);
}
export async function changed(a: AgentCheckout, includeUntracked: boolean) {
  const staged = await a.run(['diff', '--cached', '--no-renames', '--name-only', '-z', '--']);
  const work = await a.run([
    'ls-files',
    '--modified',
    '--deleted',
    ...(includeUntracked ? ['--others', '--exclude-standard'] : []),
    '-z',
    '--',
  ]);
  return names(staged.data + work.data);
}

export async function filesState(a: AgentCheckout, files: readonly string[]) {
  const state = [];
  const regular = [];
  const stats = await inGroups(files, async (path) => {
    a.signal.throwIfAborted();
    const file = await contained(a.d, a.w.root, path);
    return { path, stat: await a.d.workspace.lstat(file) };
  });
  for (const { path, stat } of stats) {
    if (stat && stat.kind !== 'file') throw new KodaError('code.path_denied');
    state.push([path, stat?.mode]);
    if (stat) regular.push(path);
  }
  // Reading without filters or -w never stages the bytes or runs a clean filter.
  for (let i = 0; i < regular.length; i += 64) {
    const { data } = await a.run([
      'hash-object',
      '--no-filters',
      '--',
      ...regular.slice(i, i + 64),
    ]);
    state.push(data);
  }
  return hash(state);
}
