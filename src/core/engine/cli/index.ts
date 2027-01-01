import { isKodaError, KodaError } from '../../kernel';
import type { WriteTx } from '../../db';
import { handoffs } from './handoff';
import { denial } from '../prompts/interrupted';
import { checked, verifyRun } from './authority';
import type { CliHost } from './host';
import { createProcesses } from './process';
import { compaction } from './compact';
import { control } from './control';
import { createStep } from './step';
import { recoverNotifications } from './tools';
import { resetStale, saved } from './state';
import type { CliDeps, CliRequest, CliRoute } from './ports';
// Only an attended owner can wait for a missing login without granting an external delivery.
function canAwaitLogin(input: CliRequest, error: unknown) {
  return (
    !input.external &&
    !input.unattended &&
    isKodaError(error) &&
    ['runtime.host_login_missing', 'provider.cli_signed_out'].includes(error.code)
  );
}

export function createCliEngine(engine: Omit<CliHost, 'deps'>, deps: CliDeps) {
  const host: CliHost = { ...engine, deps };
  const { ctx } = host;
  const pool = createProcesses(host);
  const handoff = handoffs(host, pool);
  const cli = {
    denial: (tx: WriteTx, runId: string, terminal: boolean) => denial(ctx, tx, runId, terminal),
    credential: (run: { sessionId: string; agentId: string }) => saved(ctx, run)?.credential_id,
    verifyRun: (runId: string, route?: CliRoute) => verifyRun(host, runId, route),
    cancelHandoffs: handoff.stop,
    requiresTransfer: handoff.requiresTransfer,
    transfer: handoff.transfer,
    boundary: handoff.boundary,
    kind: deps.kind,
    ...control(host, pool),
    ...compaction(host, pool),
    step: createStep(host, pool),
    lifecycle: pool.lifecycle,
    established: pool.established,
    intake(
      request: Omit<CliRequest, 'tainted'> & { tainted?: boolean },
      deny?: () => never,
      requiresSkill = false,
    ) {
      const tainted =
        request.tainted ||
        request.external ||
        !!ctx.db.conn
          .prepare("select 1 from session_taint where session_id=? and state='tainted'")
          .get(request.sessionId);
      const input = { ...request, tainted };
      try {
        const runtime = deps.kind(input);
        if (runtime !== 'native') {
          try {
            const target = checked(deps, input);
            if (requiresSkill && !target.skillsSynced) throw new KodaError('skill.not_available');
          } catch (error) {
            if (!canAwaitLogin(input, error)) throw error;
          }
        }
        return runtime;
      } catch (error) {
        if (
          deny &&
          input.external &&
          isKodaError(error) &&
          (error.code.startsWith('runtime.') || error.code === 'provider.cli_signed_out')
        )
          deny();
        throw error;
      }
    },
    recover() {
      resetStale(ctx);
      recoverNotifications(host);
    },
    endSession(sessionId: string) {
      for (const s of pool.sessions.values())
        if (s.input.sessionId === sessionId) void pool.dispose(s).catch(() => {});
    },
    purge(tx: WriteTx, conversationId: string, only: string | null = null) {
      const rows = tx.conn
        .prepare(
          'select id,handoff_summary_blob as blob from sessions where conversation_id=? and (? is null or id=?)',
        )
        .all(conversationId, only, only) as { id: string; blob: string | null }[];
      for (const { id, blob } of rows) {
        if (blob) deps.blobs.removeRef(tx, blob, { kind: 'compaction_summary', id });
        tx.afterCommit(() => cli.endSession(id));
      }
    },
    async close() {
      handoff.stop();
      await pool.close();
    },
  };
  ctx.cli = cli;
  return cli;
}
export type CliEngine = ReturnType<typeof createCliEngine>;
