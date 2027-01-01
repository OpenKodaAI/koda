import { homedir } from 'node:os';
import * as z from 'zod';
import type { HostAutonomy } from '../../host-side/autonomy';
import { createHostInstalls, type HostInstalls } from '../../host-side/installs';
import { createReplies } from '../../host-side/runs';
import type { IntegrationCataloguePort } from '../../integrations';
import type { Logger } from '../../kernel';
import type { Blobs } from '../../storage';
import { writeTriggerAccount } from './m10-host-accounts';
import { writeAgent } from './m10-host-agent';
import { writeRepositories } from './m10-host-repositories';
import { late } from './late';
import type { buildAutomations } from './m7-automations';
import type { buildEvents } from './m7-events';
import type { Kernel } from './types';

/** The automations that a desktop installed here, over the engine of this host (L24b §5.33.4). */

type Automations = ReturnType<typeof buildAutomations>;
type Intake = ReturnType<typeof buildEvents>;
const RUN = 'install_run';

export function hostInstalls(
  k: Kernel,
  deps: {
    logger: Logger;
    blobs: Blobs;
    catalogue(): IntegrationCataloguePort;
    autonomy(): Pick<HostAutonomy, 'stopOf' | 'returned' | 'reconciled'>;
  },
): HostInstalls & { connect(automations: Automations, intake: Intake): void } {
  const made = late<{ automations: Automations; intake: Intake }>('installs of a host');
  const replies = createReplies(k.db, () => k.clock.now());
  const at = { clock: k.clock, home: k.ports.osUser.homeDir ?? homedir() };
  const known = k.db.conn.prepare('select 1 from agents where id = ?');
  const installs = createHostInstalls({
    ...{ db: k.db, clock: k.clock, logger: deps.logger, blobs: deps.blobs },
    targets() {
      const { automations, intake } = made.get();
      return {
        automations: automations.installed,
        handOver: automations.handOver,
        intake: { ...intake.installed, adopt: intake.handOver.adopt },
        runView: automations.runView,
        byHand: (id, cause, bind) => automations.runHere(id, cause, 'local-desktop', bind),
      };
    },
    account(tx, account, { api, repositories }) {
      const parts = { clock: k.clock, meta: k.meta, catalogue: deps.catalogue() };
      writeTriggerAccount(parts, tx, account, api);
      if (repositories) writeRepositories(k, tx, account.accountId, repositories);
    },
    agent(tx, template) {
      // Every run writes it as the policy says then. Until the first one it is only a name.
      const primary = template.models.find(({ role }) => role === 'primary');
      if (primary && !known.get(template.agent.id)) writeAgent(at, tx, template, primary);
    },
    autonomy: {
      stopOf: (id) => deps.autonomy().stopOf(id),
      returned: () => deps.autonomy().returned(),
      reconciled: () => deps.autonomy().reconciled(),
    },
    replies: {
      of: (id) => replies.of(RUN, id, z.string()),
      keep: (tx, id, runId) => replies.keep(tx, RUN, id, runId),
    },
  });
  return { ...installs, connect: (automations, intake) => made.set({ automations, intake }) };
}
