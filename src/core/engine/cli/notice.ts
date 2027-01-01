import type { WriteTx } from '../../db';
import { modelNotice } from '../runner/model-notice';
import type { RunFacts } from '../runner/model-step';
import type { EngineCtx } from '../runs/context';
import type { CliTarget } from './ports';

/** Says once in a session why its CLI has no tools of Koda on this host (L05 §5.14.2). */
export function bridgeNotice(
  ctx: EngineCtx,
  run: RunFacts,
  { unbridged, runtime }: Pick<CliTarget, 'unbridged' | 'runtime'>,
): void {
  if (!unbridged) return;
  const key = unbridged.replace('runtime.', 'run.notice.');
  ctx.db.write((tx) => sayOnce(ctx, tx, run, key, { runtime }));
}

/** The log keeps each run that a host lowered, and the person reads of it once (L05 §5.14.3). */
export function cappedAccess(
  ctx: EngineCtx,
  tx: WriteTx,
  run: Pick<RunFacts, 'runId' | 'sessionId' | 'conversationId'>,
  { capped, runtime, hostId, mode }: Pick<CliTarget, 'capped' | 'runtime' | 'hostId' | 'mode'>,
): void {
  if (!capped) return;
  ctx.log.append(tx, run.sessionId, {
    type: 'runtime.full_access_capped',
    principal: 'system',
    runId: run.runId,
    payload: {
      ...{ runId: run.runId, runtime, targetKey: hostId ?? 'local' },
      ...{ unenforced: [...capped], mode },
    },
  });
  sayOnce(ctx, tx, run, 'run.notice.runtime_full_access_capped', { runtime });
}

function sayOnce(
  ctx: EngineCtx,
  tx: WriteTx,
  run: Parameters<typeof modelNotice>[2],
  key: string,
  params: Record<string, string>,
) {
  const said = tx.conn
    .prepare("select 1 from messages where session_id = ? and json_extract(notice, '$.key') = ?")
    .get(run.sessionId, key);
  if (!said) modelNotice(ctx, tx, run, key, params);
}
