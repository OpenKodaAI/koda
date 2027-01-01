import type * as z from 'zod';
import type { ListInputSchema } from '@koda/contracts/rpc/agents';
import type { AgentsService } from '../../agents';
import { notImplemented, type Implementer } from './shared';

/**
 * Package P4 (L10): `agents.*`, `onboarding.starterTeam`, `onboarding.createTeam`. The facade is
 * `core/agents`' service; `undefined` keeps the stubs. `list` is also the
 * `system.boot.sidebar.agents` part (L01 §3.3). Deferred procedures (`agents.live`, M3;
 * `agents.storage`, export and import, M4) are not in contract 0.2.
 */
export type AgentsFacade = Pick<AgentsService, 'list'> & Partial<AgentsService>;

/** True when the facade serves every procedure (a boot-only fake serves `list` alone). */
function isService(facade: AgentsFacade): facade is AgentsService {
  const keys: readonly (keyof AgentsService)[] = [
    'get',
    'activity',
    'instructionVersions',
    'templates',
    'validate',
    'draft',
    'saveDraft',
    'discardDraft',
    'create',
    'update',
    'restoreInstructions',
    'duplicate',
    'pause',
    'resume',
    'archive',
    'unarchive',
    'delete',
    'reorder',
    'saveTemplate',
    'renameTemplate',
    'deleteTemplate',
    'restoreTemplate',
    'starterTeam',
    'createTeam',
  ];
  return keys.every((key) => typeof facade[key] === 'function');
}

/** `agents.list` input after parsing (defaults applied). */
export type AgentListInput = z.output<typeof ListInputSchema>;

function stubs(os: Implementer) {
  return {
    agents: {
      list: os.agents.list.handler(notImplemented('agents.list')),
      get: os.agents.get.handler(notImplemented('agents.get')),
      activity: os.agents.activity.handler(notImplemented('agents.activity')),
      instructionVersions: os.agents.instructionVersions.handler(
        notImplemented('agents.instructionVersions'),
      ),
      templates: os.agents.templates.handler(notImplemented('agents.templates')),
      validate: os.agents.validate.handler(notImplemented('agents.validate')),
      draft: os.agents.draft.handler(notImplemented('agents.draft')),
      saveDraft: os.agents.saveDraft.handler(notImplemented('agents.saveDraft')),
      discardDraft: os.agents.discardDraft.handler(notImplemented('agents.discardDraft')),
      create: os.agents.create.handler(notImplemented('agents.create')),
      update: os.agents.update.handler(notImplemented('agents.update')),
      restoreInstructions: os.agents.restoreInstructions.handler(
        notImplemented('agents.restoreInstructions'),
      ),
      duplicate: os.agents.duplicate.handler(notImplemented('agents.duplicate')),
      pause: os.agents.pause.handler(notImplemented('agents.pause')),
      resume: os.agents.resume.handler(notImplemented('agents.resume')),
      archive: os.agents.archive.handler(notImplemented('agents.archive')),
      unarchive: os.agents.unarchive.handler(notImplemented('agents.unarchive')),
      delete: os.agents.delete.handler(notImplemented('agents.delete')),
      reorder: os.agents.reorder.handler(notImplemented('agents.reorder')),
      saveTemplate: os.agents.saveTemplate.handler(notImplemented('agents.saveTemplate')),
      renameTemplate: os.agents.renameTemplate.handler(notImplemented('agents.renameTemplate')),
      deleteTemplate: os.agents.deleteTemplate.handler(notImplemented('agents.deleteTemplate')),
      restoreTemplate: os.agents.restoreTemplate.handler(notImplemented('agents.restoreTemplate')),
    },
    onboarding: {
      starterTeam: os.onboarding.starterTeam.handler(notImplemented('onboarding.starterTeam')),
      createTeam: os.onboarding.createTeam.handler(notImplemented('onboarding.createTeam')),
    },
  };
}

export function agentsRoutes(os: Implementer, agents: AgentsFacade | undefined) {
  if (!agents || !isService(agents)) return stubs(os);
  const a = agents;
  return {
    agents: {
      list: os.agents.list.handler(({ input, context }) => a.list(input, context.principal)),
      get: os.agents.get.handler(({ input }) => a.get(input)),
      activity: os.agents.activity.handler(({ input }) => a.activity(input)),
      instructionVersions: os.agents.instructionVersions.handler(({ input }) =>
        a.instructionVersions(input),
      ),
      templates: os.agents.templates.handler(() => a.templates()),
      validate: os.agents.validate.handler(({ input }) => a.validate(input)),
      draft: os.agents.draft.handler(({ context }) => a.draft(context)),
      saveDraft: os.agents.saveDraft.handler(({ input, context }) => a.saveDraft(input, context)),
      discardDraft: os.agents.discardDraft.handler(({ input, context }) =>
        a.discardDraft(input, context),
      ),
      create: os.agents.create.handler(({ input, context }) => a.create(input, context)),
      update: os.agents.update.handler(({ input, context }) => a.update(input, context)),
      restoreInstructions: os.agents.restoreInstructions.handler(({ input, context }) =>
        a.restoreInstructions(input, context),
      ),
      duplicate: os.agents.duplicate.handler(({ input, context }) => a.duplicate(input, context)),
      pause: os.agents.pause.handler(({ input, context }) => a.pause(input, context)),
      resume: os.agents.resume.handler(({ input, context }) => a.resume(input, context)),
      archive: os.agents.archive.handler(({ input, context }) => a.archive(input, context)),
      unarchive: os.agents.unarchive.handler(({ input, context }) => a.unarchive(input, context)),
      delete: os.agents.delete.handler(({ input, context }) => a.delete(input, context)),
      reorder: os.agents.reorder.handler(({ input, context }) => a.reorder(input, context)),
      saveTemplate: os.agents.saveTemplate.handler(({ input, context }) =>
        a.saveTemplate(input, context),
      ),
      renameTemplate: os.agents.renameTemplate.handler(({ input, context }) =>
        a.renameTemplate(input, context),
      ),
      deleteTemplate: os.agents.deleteTemplate.handler(({ input, context }) =>
        a.deleteTemplate(input, context),
      ),
      restoreTemplate: os.agents.restoreTemplate.handler(({ input, context }) =>
        a.restoreTemplate(input, context),
      ),
    },
    onboarding: {
      starterTeam: os.onboarding.starterTeam.handler(() => a.starterTeam()),
      createTeam: os.onboarding.createTeam.handler(({ input, context }) =>
        a.createTeam(input, context),
      ),
    },
  };
}
