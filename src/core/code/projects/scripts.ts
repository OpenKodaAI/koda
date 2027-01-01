import type { WorktreeView } from '@koda/contracts/entities/code';
import { symlink } from 'node:fs/promises';
import ignore from 'ignore';
import { KodaError } from '../../kernel';
import { publishEvent } from '../../db';
import type { ProjectsDeps } from './ports';
import type { Catalog } from './catalog';
import { configuration, textFile } from './review';
import { commands, contained, hash, pathsOf } from './shared';
import type { WorkingCopy } from '../ports';

export async function share(d: ProjectsDeps, w: WorkingCopy, signal: AbortSignal) {
  const { workspace: ws } = d;
  const config = await configuration(d, w.mainRoot);
  const patterns = ignore()
    .add(await textFile(d, w.mainRoot, '.worktreeinclude'))
    .add(config.include);
  const selected = await commands(
    d,
    w.mainRoot,
    signal,
  )(['ls-files', '--cached', '--others', '-z'], { maxBytes: 32 * 1024 * 1024 });
  let count = 0,
    total = 0;
  async function copy(path: string, link: boolean) {
    signal.throwIfAborted();
    const src = await contained(d, w.mainRoot, path);
    const dest = await contained(d, w.root, path);
    const st = await ws.lstat(src);
    if (!st || (await ws.lstat(dest)) || st.kind === 'symlink') return;
    if (!link && (st.kind !== 'file' || st.nlink > 1)) return;
    if (link && st.kind !== 'dir' && st.kind !== 'file') return;
    if (!link && (++count > 2000 || (total += st.size) > 200 * 1024 * 1024)) return;
    await ws.mkdir(pathsOf(d).dirname(dest));
    await contained(d, w.root, path);
    await contained(d, w.mainRoot, path);
    if (!link) {
      await ws.copy(src, dest, { overwrite: false, recursive: false });
    } else if (ws.platform === 'win32' && st.kind === 'dir' && ws.target.kind === 'local')
      await symlink(src, dest, 'junction');
    else await ws.symlink(src, dest);
  }
  async function checkedCopy(path: string, link: boolean) {
    try {
      await copy(path, link);
    } catch (e) {
      if (
        !(e instanceof KodaError) ||
        ![
          'code.path_denied',
          'git.invalid_ref',
          'guardrail.outside_scope',
          'guardrail.denied',
          'guardrail.denylisted_path',
          'fs.not_found',
        ].includes(e.code)
      )
        throw e;
    }
  }
  for (const path of config.link) await checkedCopy(path, true);
  for (const path of selected.data.split('\0')) {
    if (!path || !patterns.ignores(path)) continue;
    await checkedCopy(path, false);
    if (count > 2000 || total > 200 * 1024 * 1024) return true;
  }
  return false;
}
export function transition(
  d: ProjectsDeps,
  c: Catalog,
  id: string,
  state: WorktreeView['state'],
  setup = c.tree(id).setup_state,
) {
  return d.db.write((tx) => {
    const t = c.tree(id);
    tx.conn
      .prepare('update worktrees set state=?,setup_state=?,updated_at=? where id=?')
      .run(state, setup, d.clock.now(), id);
    if (setup === 'failed' && t.setup_state !== 'failed')
      publishEvent(d, tx, 'worktree.setup_failed', 'system', {
        repoId: t.repo_id,
        worktreeId: t.id,
      });
    return c.feed(tx, t.repo_id, id);
  });
}
export async function script(
  d: ProjectsDeps,
  c: Catalog,
  w: WorkingCopy,
  kind: 'setup' | 'archive',
  signal: AbortSignal,
  manual = false,
) {
  const r = c.row(w.repoId);
  const approved = kind === 'setup' ? r.setup_script_hash_ok : r.archive_script_hash_ok;
  if (!approved && !manual) return;
  const commands = (await configuration(d, w.mainRoot))[kind];
  if (!approved || !commands.length || hash(commands) !== approved) {
    if (manual) throw new KodaError('code.script_not_approved');
    return;
  }
  await c.authority(w, signal);
  const controller = new AbortController();
  const cancel = d.clock.setTimer(kind === 'setup' ? 1800000 : 300000, () => controller.abort());
  if (kind === 'setup') transition(d, c, w.worktreeId, 'setup', 'running');
  try {
    const target = c.resolve(w.worktreeId, true);
    const result = await d.terminals.runScript({
      worktreeId: target.worktreeId,
      kind,
      commands,
      signal: AbortSignal.any([signal, controller.signal]),
    });
    if (kind === 'setup')
      transition(d, c, w.worktreeId, 'ready', result.exitCode === 0 ? 'done' : 'failed');
    return result.id;
  } catch (e) {
    if (kind === 'setup') transition(d, c, w.worktreeId, 'ready', 'failed');
    if (manual) throw e;
  } finally {
    cancel();
  }
}
