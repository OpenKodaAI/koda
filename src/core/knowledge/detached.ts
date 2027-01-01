import type { WriteTx } from '../db';
import { interruptedMedia } from './media';

/** Only detached copies. A copied job cannot safely reuse another installation's paid results. */
export function clearMediaCheckpoints(conn: WriteTx['conn']) {
  if (
    conn.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='knowledge_items'").get()
  ) {
    const owners = `SELECT substr(suffix,1,instr(suffix,':')-1) FROM
      (SELECT substr(key,length('knowledge-media:')+1) AS suffix
       FROM kernel_meta WHERE key GLOB 'knowledge-media:*:*')`;
    conn
      .prepare(
        `UPDATE knowledge_items SET status='paused',stage=NULL,paused_reason='confirm',
      estimated_tokens=0,estimated_cost_micro=NULL,warning_codes=?,next_sync_at=NULL,error_code=NULL
      WHERE status<>'deleting' AND id IN (${owners})`,
      )
      .run(JSON.stringify([interruptedMedia]));
    conn
      .prepare(
        `UPDATE sync_jobs SET state='idle',next_due_at=NULL,last_error='knowledge.budget_paused',
      network_error=0 WHERE kind='knowledge' AND target_id IN (${owners})`,
      )
      .run();
  }
  conn.prepare("DELETE FROM kernel_meta WHERE key GLOB 'knowledge-consent:*'").run();
  conn.prepare("DELETE FROM kernel_meta WHERE key GLOB 'knowledge-media:*'").run();
}
