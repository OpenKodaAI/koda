import * as z from 'zod';
import { HomeGrantsSchema, type HomeGrants } from '@koda/contracts/link/run-bundle';
import { publishEvent } from '../../db';
import { KodaError } from '../../kernel';
import type { HomeRun, HostHomeDeps } from './ports';

/**
 * Who asks (L24b §3.2). The host names a root and a run: both have to be runs that this desktop
 * knows on that host, in the tree that it says. What the run may reach was written down when its
 * bundle was made, so nothing that the host says can add to it.
 */

const RowSchema = z.object({
  run_id: z.string(),
  root_run_id: z.string(),
  agent_id: z.string(),
  session_id: z.string(),
  home_grants: z.string().transform((text) => JSON.parse(text) as unknown),
  root_kind: z.string(),
  root_state: z.string(),
  state: z.string(),
  stops: z.int(),
  repeated: z.int(),
});
const FIND = `select h.run_id, h.root_run_id, r.agent_id, h.session_id, g.home_grants,
    root.kind as root_kind, root.state as root_state, h.state,
    h.pending_control is not null or root.pending_control is not null as stops,
    exists (select 1 from host_home_calls c where c.host_id = h.host_id and c.call_id = @callId
      and c.run_id = h.run_id) as repeated
  from host_runs h join runs r on r.id = h.run_id
    join host_runs root on root.run_id = h.root_run_id and root.host_id = h.host_id
    join host_runs g on g.run_id = h.grants_run_id and g.host_id = h.host_id
  where h.run_id = @runId and h.host_id = @hostId and h.root_run_id = @rootRunId`;

export interface Asked {
  hostId: string;
  rootRunId: string;
  runId: string;
  service: string;
  callId?: string;
  /** It waited on the host, so its tree may be over. */
  replayed: boolean;
}

const ROOTS: ReadonlySet<string> = new Set(['root', 'autonomous']);
const NO_GRANTS: HomeGrants = {
  ...{ tools: [], knowledgeItemIds: [], skillIds: [], routineIds: [], workerAgentIds: [] },
  ...{ mcp: [], vaultEntries: [] },
};

export function createCheck(deps: Pick<HostHomeDeps, 'db' | 'publisher' | 'headers'>) {
  const { db } = deps;
  const find = db.conn.prepare(FIND);

  function known(asked: Asked): HomeRun | 'stopped' | undefined {
    const { hostId, rootRunId, runId, callId = null } = asked;
    const row = RowSchema.optional().parse(find.get({ hostId, rootRunId, runId, callId }));
    if (!row || !ROOTS.has(row.root_kind)) return undefined;
    const open = (state: string) => state === 'accepted' || (asked.replayed && state === 'ended');
    if (!open(row.root_state) || !open(row.state)) return undefined;
    // Nobody here waits for more of it. What was answered before is only said again.
    if (row.stops && !row.repeated) return 'stopped';
    return {
      ...{ hostId, rootRunId, runId, agentId: row.agent_id, sessionId: row.session_id },
      // A run whose bundle was made before there were grants may reach nothing.
      grants: HomeGrantsSchema.catch(NO_GRANTS).parse(row.home_grants),
    };
  }

  function denied({ hostId, service, callId }: Asked, reason: string): KodaError {
    db.write((tx) =>
      publishEvent(
        deps.publisher,
        tx,
        'host.home_denied',
        `host:${hostId}` as 'system',
        {
          hostId: hostId as `hst_${string}`,
          service,
          reason,
          ...(callId === undefined ? {} : { callId }),
        },
        { entityKind: 'host', entityId: hostId },
      ),
    );
    return new KodaError('rpc.forbidden');
  }

  return {
    /** Throws `rpc.forbidden`, with a line in the audit log. `may`: whether the target is granted. */
    async run(asked: Asked, may: (run: HomeRun) => boolean): Promise<HomeRun> {
      let run = known(asked);
      if (!run) {
        // The host writes the header of a run with the run, so it can be ahead of what is here.
        await deps.headers(asked.hostId);
        run = known(asked);
      }
      if (!run) throw denied(asked, 'unknown_run');
      if (run === 'stopped') {
        // What waited on the host is decided when its log has said how the run ended.
        if (asked.replayed) throw new KodaError('host.busy');
        throw denied(asked, 'run_stopped');
      }
      if (!may(run)) throw denied(asked, 'not_granted');
      return run;
    },
  };
}
export type Check = ReturnType<typeof createCheck>;
