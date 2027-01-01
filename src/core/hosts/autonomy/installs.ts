import * as z from 'zod';
import { AutomationIdSchema } from '@koda/contracts/entities/automation-runs';
import type { Db } from '../../db';
import type { Install } from './ports';

/** What the card reads of `host_installs`, and what happens to all rows of a host at once. */

const Row = z.object({
  installId: z.string(),
  automationId: AutomationIdSchema,
  name: z.string(),
  state: z.enum(['installing', 'installed', 'uninstall_owed', 'desktop']),
  desired: z.enum(['installed', 'paused', 'removed']),
  desiredReason: z.string().nullable(),
  revWanted: z.int(),
  revInstalled: z.int().nullable(),
  observed: z
    .string()
    .nullable()
    .transform((text): unknown => (text === null ? null : JSON.parse(text))),
  owedAt: z.int().nullable(),
  uninstallOwed: z.literal([0, 1]).transform(Boolean),
  behind: z.literal([0, 1]).transform(Boolean),
});

export function readInstalls(db: Db) {
  const of = db.conn.prepare(
    `select i.install_id as installId, i.automation_id as automationId, i.name, i.state,
       i.desired, i.desired_reason as desiredReason, i.rev_wanted as revWanted,
       i.rev_installed as revInstalled, i.observed_json as observed,
       i.uninstall_owed as uninstallOwed, i.owed_at as owedAt,
       coalesce(i.generation_acked < i.generation, 0) as behind
       from host_installs i
      where i.host_id = ? and i.removed_at is null order by i.name, i.install_id`,
  );
  const agents = db.conn
    .prepare(
      `select id from agents where id in (
         select a.agent_id from host_installs i join automations a on a.id = i.automation_id
          where i.host_id = @hostId and i.removed_at is null
         union all
         select f.value from host_installs i, json_each(i.facts_json, '$.agentIds') f
          where i.host_id = @hostId and i.removed_at is null) order by id`,
    )
    .pluck();
  return {
    of: (hostId: string): Install[] => z.array(Row).parse(of.all(hostId)),
    agents: (hostId: string) => agents.all({ hostId }) as string[],
  };
}
export type Installs = ReturnType<typeof readInstalls>;
