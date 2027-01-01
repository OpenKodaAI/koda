import { idSchema } from '@koda/contracts/schemas/ids';
const terminalId = idSchema('trm');
import { readFile } from 'node:fs/promises';
import { TerminalViewSchema, type TerminalView } from '@koda/contracts/entities/terminals';
import { KodaError } from '../kernel';
import type { WriteTx } from '../db';
import type { TerminalDeps } from './ports';
import { hostRows } from './host-rows';

const owner = (id: string) => ({ kind: 'terminal_scrollback' as const, id });
export function terminalRows(d: TerminalDeps) {
  const { db, feed, domainBus, blobs } = d;
  const hosts = hostRows(db);
  // Restore clears tmux_session. An erased shell still excludes closed rows from every view.
  const select = `select id,repo_id as repoId,worktree_id as worktreeId,host_id as hostId,title,cwd,shell,kind,state,exit_code as exitCode,cols,rows from terminals where shell<>'' and (tmux_session is null or tmux_session not like 'close:%')`;
  function view(raw: unknown) {
    return TerminalViewSchema.parse(
      Object.fromEntries(
        Object.entries(raw as Record<string, unknown>).filter(
          ([k, v]) => k === 'exitCode' || v !== null,
        ),
      ),
    );
  }
  function current(id: string) {
    const row = db.conn.prepare(select + ' and id=?').get(id);
    return row ? view(row) : undefined;
  }
  function list(worktreeId?: string) {
    return db.conn
      .prepare(select + ' and (? is null or worktree_id=?) order by created_at,id')
      .all(worktreeId ?? null, worktreeId ?? null)
      .map(view);
  }
  function requireRow(id: string) {
    const row = current(id);
    if (!row) throw new KodaError('rpc.not_found');
    return row;
  }
  function blobId(id: string) {
    const value = db.conn
      .prepare('select scrollback_blob_id from terminals where id=?')
      .pluck()
      .get(id);
    return typeof value === 'string' ? value : undefined;
  }
  function changed(tx: WriteTx, id: string, op: 'upsert' | 'delete' = 'upsert') {
    return feed.append(tx, [{ topic: 'terminals', entityId: id, op }]);
  }
  function reserve(v: TerminalView) {
    db.write((tx) => {
      if (list().length >= 64 || (v.worktreeId && list(v.worktreeId).length >= 20))
        throw new KodaError('terminal.limit');
      tx.conn
        .prepare(
          `insert into terminals(id,repo_id,worktree_id,host_id,title,cwd,shell,kind,state,cols,rows,created_at) values(?,?,?,?,?,?,?,?,'starting',?,?,?)`,
        )
        .run(
          v.id,
          v.repoId ?? null,
          v.worktreeId ?? null,
          v.hostId ?? null,
          v.title,
          v.cwd,
          v.shell,
          v.kind,
          v.cols,
          v.rows,
          d.clock.now(),
        );
      changed(tx, v.id);
    });
  }
  function restart(v: TerminalView) {
    db.write((tx) => {
      const updated = tx.conn
        .prepare(
          `update terminals set state='starting',exit_code=null,shell=?,kind='user'
      where id=? and state='exited' and shell<>'' and tmux_session is null and cwd=? and repo_id is ? and worktree_id is ? and host_id is ?`,
        )
        .run(v.shell, v.id, v.cwd, v.repoId ?? null, v.worktreeId ?? null, v.hostId ?? null);
      if (!updated.changes) throw new KodaError('terminal.exited');
      changed(tx, v.id);
    });
  }
  function connectionState(id: string, state: 'lost' | 'reattaching') {
    db.write((tx) => {
      const result = tx.conn
        .prepare(
          `update terminals set state=? where id=? and shell<>'' and state<>'exited' and state<>?`,
        )
        .run(state, id, state);
      if (result.changes) changed(tx, id);
    });
  }
  function transition(id: string, state: 'running' | 'exited', code: number | null = null) {
    return db.write((tx) => {
      const updated = tx.conn
        .prepare(
          `update terminals set state=?,exit_code=?,tmux_session=case when ?='exited' then null else tmux_session end where id=? and shell<>''`,
        )
        .run(state, code, state, id);
      if (!updated.changes) return feed.head();
      if (state === 'running') {
        const old = blobId(id);
        if (old) {
          tx.conn
            .prepare('update terminals set scrollback_blob_id=null,last_output_at=null where id=?')
            .run(id);
          blobs.removeRef(tx, old, owner(id));
        }
      }
      tx.afterCommit(() =>
        state === 'running'
          ? domainBus.emit('terminal.opened', { terminalId: terminalId.parse(id) })
          : domainBus.emit('terminal.exited', { terminalId: terminalId.parse(id), state: code }),
      );
      return changed(tx, id);
    });
  }
  function update(id: string, patch: Partial<Pick<TerminalView, 'cols' | 'rows' | 'title'>>) {
    return db.write((tx) => {
      const v = { ...requireRow(id), ...patch };
      tx.conn
        .prepare('update terminals set title=?,cols=?,rows=? where id=?')
        .run(v.title, v.cols, v.rows, id);
      return changed(tx, id);
    });
  }
  function remove(id: string, deferHost?: string) {
    return db.write((tx) => {
      const old = blobId(id);
      if (deferHost) hosts.defer(tx, id, deferHost);
      else if (!tx.conn.prepare("delete from terminals where id=? and shell<>''").run(id).changes)
        throw new KodaError('rpc.not_found');
      if (old) blobs.removeRef(tx, old, owner(id));
      tx.afterCommit(() => domainBus.emit('terminal.closed', { terminalId: terminalId.parse(id) }));
      return changed(tx, id, 'delete');
    });
  }
  async function save(id: string, data: string) {
    if (!data || requireRow(id).kind === 'signin') return;
    const old = blobId(id);
    await blobs.put(Buffer.from(data), owner(id), {
      mime: 'text/plain',
      maxBytes: 16 * 1024 * 1024,
      bind(tx, key) {
        if (
          !tx.conn
            .prepare('update terminals set scrollback_blob_id=?,last_output_at=? where id=?')
            .run(key, d.clock.now(), id).changes
        )
          throw new KodaError('terminal.exited');
        if (old && old !== key) blobs.removeRef(tx, old, owner(id));
      },
    });
  }
  async function read(id: string) {
    const key = blobId(id);
    if (!key) return '';
    const blob = blobs.resolve(key);
    if (!blob || blob.size > 16 * 1024 * 1024 || (await blobs.verify(key)) !== 'ok') return '';
    return d.redactor.redact(await readFile(blob.path, 'utf8')).text;
  }
  for (const row of list()) {
    if (row.state === 'exited') continue;
    if (hosts.owns(row)) connectionState(row.id, 'lost');
    else transition(row.id, 'exited');
  }
  return {
    hosts,
    connectionState,
    list,
    current,
    changed,
    requireRow,
    reserve,
    restart,
    transition,
    update,
    remove,
    save,
    read,
  };
}
