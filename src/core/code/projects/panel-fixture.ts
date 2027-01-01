import { join } from 'node:path';
import type { ObjectFormat } from '../ports';
import { caller, setup } from './fixture';

export function panelCheckouts<T extends Parameters<typeof setup>[0]>(migratedTestDb: () => T) {
  return async function checkout(format: ObjectFormat, finish: Parameters<typeof setup>[2]) {
    const t = migratedTestDb();
    const f = await setup(t, format, finish);
    await f.git('add', '--', '.koda');
    await f.git('commit', '-m', 'project');
    const { worktreeId } = f.p.access.primary(f.repoId);
    const totals = () =>
      f.t.db.conn.prepare('select added,removed from worktrees where id=?').get(worktreeId);
    const refresh = (signal?: AbortSignal) =>
      f.api.sourceControl({ worktreeId }, { ...caller, ...(signal ? { signal } : {}) });
    const diff = (path: string, staged = false) => f.api.diff({ worktreeId, path, staged }, caller);
    return { ...f, t, file: join(f.root, 'a.md'), refresh, diff, totals };
  };
}
