import * as z from 'zod';
import { idSchema } from '@koda/contracts/schemas/ids';
import type { TerminalView } from '@koda/contracts/entities/terminals';
import { KodaError } from '../kernel';
import type { Db, WriteTx } from '../db';
import { remoteHost, sessionName } from './tmux';

function marker(hostId: string, id: string) {
  if (!remoteHost(hostId)) throw new KodaError('core.no_host');
  return 'close:' + hostId + ':' + sessionName(id);
}
const obligation = z.object({ id: idSchema('trm'), tmux_session: z.string() });
const pending = `state='exited' and kind='user' and shell='' and cwd='' and title=''
  and repo_id is null and worktree_id is null and scrollback_blob_id is null`;
export function hostRows(db: Db) {
  function owns(row: TerminalView) {
    if (row.kind !== 'user' || !remoteHost(row.hostId)) return false;
    return (
      db.conn
        .prepare('select tmux_session from terminals where id=? and host_id=?')
        .pluck()
        .get(row.id, row.hostId) === sessionName(row.id)
    );
  }
  function record(id: string, hostId: string) {
    db.write(({ conn }) => {
      const changed = conn
        .prepare(
          `update terminals set tmux_session=? where id=? and host_id=?
        and kind='user' and state='starting' and shell<>''`,
        )
        .run(sessionName(id), id, hostId);
      if (!changed.changes) throw new KodaError('terminal.exited');
    });
  }
  function defer(tx: WriteTx, id: string, hostId: string) {
    const changed = tx.conn
      .prepare(
        `update terminals set repo_id=null,worktree_id=null,title='',cwd='',shell='',
      state='exited',tmux_session=?,exit_code=null,scrollback_blob_id=null,cols=2,rows=1,
      created_at=0,last_output_at=null where id=? and host_id=? and kind='user' and tmux_session=?`,
      )
      .run(marker(hostId, id), id, hostId, sessionName(id));
    if (!changed.changes) throw new KodaError('terminal.exited');
  }
  function outstanding(hostId: string) {
    if (!remoteHost(hostId)) return [];
    const ids: string[] = [];
    const rows = db.conn
      .prepare(`select id,tmux_session from terminals where host_id=? and ${pending}`)
      .all(hostId);
    for (const row of rows) {
      const parsed = obligation.safeParse(row);
      if (parsed.success && parsed.data.tmux_session === marker(hostId, parsed.data.id))
        ids.push(parsed.data.id);
    }
    return ids;
  }
  function completed(hostId: string, id: string) {
    db.write(({ conn }) =>
      conn
        .prepare(`delete from terminals where id=? and host_id=? and tmux_session=? and ${pending}`)
        .run(id, hostId, marker(hostId, id)),
    );
  }
  return { owns, record, defer, outstanding, completed };
}
