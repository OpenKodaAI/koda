import { requiresLocalReading } from '../context-data-meta';
import type { CreationForm } from '../entities/agent';
import { defineAccessFor, defineTopics, type ProcedureMeta } from '../procedure-meta';
import { entityTopic } from '../topics';
import type { UpdateInput, agentsContract, onboardingTeamContract } from './agents';
import { agentUpdateAccess, type AgentAccessRow } from './agents-access';

/** Metadata of `agents.*` and L10's `onboarding.*` (L01 §3.2). Re-exported by `rpc/agents.ts`. */

const SINCE = '0.2';
/** Inputs that are a few ids and short strings. */
const SMALL_INPUT = 4_096;
const agentTopics = defineTopics<{ id: string }>(({ id }) => [entityTopic('agent', id)]);

export const agentsMeta = {
  'agents.list': {
    kind: 'query',
    access: 'remote-allowed',
    scope: 'read',
    since: SINCE,
    topics: () => ['agents'],
  },
  'agents.get': {
    kind: 'query',
    access: 'remote-allowed',
    scope: 'read',
    since: SINCE,
    topics: agentTopics,
  },
  'agents.activity': {
    kind: 'query',
    access: 'remote-allowed',
    scope: 'read',
    since: SINCE,
    topics: agentTopics,
  },
  'agents.instructionVersions': {
    kind: 'query',
    access: 'remote-allowed',
    scope: 'read',
    since: SINCE,
    topics: agentTopics,
  },
  'agents.templates': {
    kind: 'query',
    access: 'remote-allowed',
    scope: 'read',
    since: SINCE,
    topics: () => ['templates'],
  },
  /** Depends on the other agents' names (uniqueness). */
  'agents.validate': {
    kind: 'query',
    access: 'remote-allowed',
    scope: 'read',
    since: SINCE,
    topics: () => ['agents'],
  },
  /** Drafts are per client and publish no topic. */
  'agents.draft': { kind: 'query', access: 'remote-allowed', scope: 'read', since: SINCE },
  /** One open draft per client: saving the same form again changes nothing. */
  'agents.saveDraft': {
    kind: 'command',
    access: 'remote-allowed',
    scope: 'manage',
    since: SINCE,
    idempotent: true,
  },
  'agents.discardDraft': {
    kind: 'command',
    access: 'remote-allowed',
    scope: 'manage',
    since: SINCE,
    idempotent: true,
    maxInputBytes: SMALL_INPUT,
    allowedAtCriticalDisk: true,
  },
  'agents.create': {
    accessFor: defineAccessFor<{ form: CreationForm }>(({ form }) =>
      form.knowledge.some(requiresLocalReading) ? 'local-only' : 'remote-with-approval',
    ),
    kind: 'command',
    access: 'remote-with-approval',
    scope: 'manage',
    since: SINCE,
  },
  'agents.update': {
    kind: 'command',
    access: 'remote-allowed',
    scope: 'manage',
    since: SINCE,
    accessFor: defineAccessFor<UpdateInput, AgentAccessRow | undefined>((input, stored) =>
      agentUpdateAccess(input, stored),
    ),
  },
  'agents.restoreInstructions': {
    kind: 'command',
    access: 'remote-allowed',
    scope: 'manage',
    since: SINCE,
    maxInputBytes: SMALL_INPUT,
  },
  'agents.duplicate': {
    kind: 'command',
    access: 'remote-with-approval',
    scope: 'manage',
    since: SINCE,
    maxInputBytes: SMALL_INPUT,
  },
  'agents.pause': {
    kind: 'command',
    access: 'remote-allowed',
    scope: 'manage',
    since: SINCE,
    maxInputBytes: SMALL_INPUT,
    allowedAtCriticalDisk: true,
  },
  'agents.resume': {
    kind: 'command',
    access: 'remote-allowed',
    scope: 'manage',
    since: SINCE,
    maxInputBytes: SMALL_INPUT,
  },
  'agents.archive': {
    kind: 'command',
    access: 'remote-allowed',
    scope: 'manage',
    since: SINCE,
    maxInputBytes: SMALL_INPUT,
    allowedAtCriticalDisk: true,
  },
  'agents.unarchive': {
    kind: 'command',
    access: 'remote-allowed',
    scope: 'manage',
    since: SINCE,
    maxInputBytes: SMALL_INPUT,
  },
  /** Local-only and requires the exact name (§7). */
  'agents.delete': {
    kind: 'command',
    access: 'local-only',
    since: SINCE,
    maxInputBytes: SMALL_INPUT,
    allowedAtCriticalDisk: true,
  },
  /** Setting the same order twice changes nothing. */
  'agents.reorder': {
    kind: 'command',
    access: 'remote-allowed',
    scope: 'manage',
    since: SINCE,
    idempotent: true,
    maxInputBytes: 16_384,
  },
  'agents.saveTemplate': {
    kind: 'command',
    access: 'remote-allowed',
    scope: 'manage',
    since: SINCE,
  },
  'agents.renameTemplate': {
    kind: 'command',
    access: 'remote-allowed',
    scope: 'manage',
    since: SINCE,
    maxInputBytes: SMALL_INPUT,
  },
  'agents.deleteTemplate': {
    kind: 'command',
    access: 'remote-allowed',
    scope: 'manage',
    since: SINCE,
    maxInputBytes: SMALL_INPUT,
    allowedAtCriticalDisk: true,
  },
  'agents.restoreTemplate': {
    kind: 'command',
    access: 'remote-allowed',
    scope: 'manage',
    since: SINCE,
    maxInputBytes: SMALL_INPUT,
  },
} as const satisfies Record<`agents.${keyof typeof agentsContract}`, ProcedureMeta>;

/** Metadata of `onboardingTeamContract`, keyed by its final paths under `onboarding`. */
export const onboardingTeamMeta = {
  'onboarding.starterTeam': { kind: 'query', access: 'local-only', since: SINCE },
  /** Idempotent per onboarding run (its required `idempotencyKey`, §5.10). */
  'onboarding.createTeam': {
    kind: 'command',
    access: 'local-only',
    since: SINCE,
    ownsIdempotencyKey: true,
  },
} as const satisfies Record<`onboarding.${keyof typeof onboardingTeamContract}`, ProcedureMeta>;
