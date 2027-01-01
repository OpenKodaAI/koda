import { asRecord, type CommandPath } from '../procedures';
import type { QueryCache } from './query-cache';

/** A command may return a summary or an external comment id, never a replacement
 * for every entity sharing that id. Refresh the affected projections instead. */
export function invalidateCode(
  cache: QueryCache,
  path: CommandPath,
  input: Record<string, unknown>,
) {
  if (path === 'code.writeTerminal' || path === 'code.openInEditor') return;
  const terminal = path.endsWith('Terminal');
  const profiles = path.includes('GitProfile');
  const repo = input['repoId'];
  const tree = input['worktreeId'];
  for (const entry of cache.all()) {
    if (!entry.path.startsWith('code.')) continue;
    if (terminal && entry.path !== 'code.listTerminals') continue;
    if (
      profiles &&
      !['code.getRepo', 'code.listRepos', 'code.listGitProfiles', 'code.forgeStatus'].includes(
        entry.path,
      )
    )
      continue;
    const query = asRecord(entry.input);
    if (repo && query['repoId'] && query['repoId'] !== repo) continue;
    if (tree && query['worktreeId'] && query['worktreeId'] !== tree) continue;
    cache.invalidate(entry);
  }
}
