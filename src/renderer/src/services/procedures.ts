import { automationMeta } from '@koda/contracts/automation-meta';
import { SEARCH_TOPICS } from '@koda/contracts/topics';
import { codeMeta } from '@koda/contracts/code-meta';
import { connectionMeta } from '@koda/contracts/connection-meta';
import { computerMeta } from '@koda/contracts/computer-meta';
import { hostMeta } from '@koda/contracts/host-meta';
import { releaseMeta } from '@koda/contracts/release-meta';
import { remoteMeta } from '@koda/contracts/remote-meta';
import { contextDataMeta } from '@koda/contracts/context-data-meta';
import { KodaError } from '@koda/contracts/errors';
import { reportMeta } from '@koda/contracts/report-meta';
import { teamMeta } from '@koda/contracts/team-meta';
import { workMeta } from '@koda/contracts/work-meta';
import type { KodaClient, meta } from '@koda/contracts/rpc';

/**
 * The renderer's copy of the procedure metadata it needs at run time (L30 §5.6): `kind`,
 * `sensitive`, `topics(input)` for queries and the entity a command touches. The contract's own
 * `meta` map (`@koda/contracts/rpc`) carries Zod-built functions, so the renderer may import it
 * only as a type. `kind`, `sensitive` and the `access` of a secret are checked against it by the compiler (the mapped type
 * below); `topics` by `test/contract/renderer-meta.contract.ts`.
 */

type Meta = typeof meta;
export type ProcedurePath = keyof Meta & string;
export type ProcedureKind = Meta[ProcedurePath]['kind'];

export type QueryPath = {
  [P in ProcedurePath]: Meta[P]['kind'] extends 'query' ? P : never;
}[ProcedurePath];
export type CommandPath = {
  [P in ProcedurePath]: Meta[P]['kind'] extends 'command' ? P : never;
}[ProcedurePath];
export type StreamPath = {
  [P in ProcedurePath]: Meta[P]['kind'] extends 'stream' ? P : never;
}[ProcedurePath];

type At<T, P extends string> = P extends `${infer H}.${infer R}`
  ? H extends keyof T
    ? At<T[H], R>
    : never
  : P extends keyof T
    ? T[P]
    : never;

/** The typed client function of one procedure (`ProcedureFn<'agents.get'>`). */
export type ProcedureFn<P extends ProcedurePath> = At<KodaClient, P>;
type AnyFn = (...args: never[]) => unknown;
export type InputOf<P extends ProcedurePath> =
  ProcedureFn<P> extends AnyFn ? Parameters<ProcedureFn<P>>[0] : never;
export type OutputOf<P extends ProcedurePath> =
  ProcedureFn<P> extends AnyFn ? Awaited<ReturnType<ProcedureFn<P>>> : never;
/** `T` of `CommandResult<T>`. */
export type CommandValue<P extends CommandPath> =
  OutputOf<P> extends { value: infer V } ? V : never;

type Sensitive<P extends ProcedurePath> = Meta[P] extends { sensitive: true } ? true : false;
/** A command with a secret in its input that only this computer may send (L03 R14). */
type Here<P extends ProcedurePath> = Meta[P] extends {
  kind: 'command';
  sensitive: true;
  access: 'local-only';
}
  ? { access: 'local-only' }
  : unknown;

export interface RendererMeta<
  K extends ProcedureKind = ProcedureKind,
  S extends boolean = boolean,
> {
  kind: K;
  sensitive: S;
  /** Told for a command with a secret: the data layer sends no such command from a phone. */
  access?: Meta[ProcedurePath]['access'];
  /** Queries: the feed topics the result depends on (L01 §5.8 grammar). */
  topics?: (input: Record<string, unknown>) => readonly string[];
  /**
   * Commands: the `topicEntity` (`<collection>/<id>`, L30 §2.2) the command changes, used for
   * per-entity serialisation and `appliedSeq`. Absent: `procedure/<path>` (serialised per path).
   */
  entity?: (input: Record<string, unknown>) => string;
}

type Table = { [P in ProcedurePath]: RendererMeta<Meta[P]['kind'], Sensitive<P>> & Here<P> };

const str = (value: unknown): string => (typeof value === 'string' ? value : '');
const fixed =
  (...topics: string[]) =>
  (): readonly string[] =>
    topics;
const byId = (collection: string) => (input: Record<string, unknown>) =>
  `${collection}/${str(input['id'])}`;
const one = (collection: string, id: string) => () => `${collection}/${id}`;

const q = { kind: 'query', sensitive: false } as const;
const c = { kind: 'command', sensitive: false } as const;
const secret = { kind: 'command', sensitive: true, access: 'local-only' } as const;
const s = { kind: 'stream', sensitive: false } as const;

const agentTopic = (input: Record<string, unknown>) => [`agent:${str(input['id'])}`];
const profileEntity = one('profile', 'usr_local');
const agentCmd = { ...c, entity: byId('agents') };
const templateCmd = { ...c, entity: byId('templates') };
const conversationCmd = { ...c, entity: byId('conversations') };
const vaultCmd = { ...c, entity: one('vault', 'vault') };
const providerTopics = { ...q, topics: fixed('providers') };
const byConnection = (input: Record<string, unknown>) => `providers/${str(input['connectionId'])}`;
const defaultsCmd = { ...c, entity: one('providers', '+defaults') };
const catalogueCmd = { ...c, entity: one('providers', '+catalogue') };
/** `conversation:<id>`, or `conversations` when the input names none (rpc/sessions-meta.ts). */
const conversationTopics =
  (...extra: string[]) =>
  (input: Record<string, unknown>) => {
    const id = str(input['conversationId']);
    return id.startsWith('cnv_') ? [`conversation:${id}`, ...extra] : ['conversations', ...extra];
  };
const byConversation = (input: Record<string, unknown>) =>
  `conversations/${str(input['conversationId'])}`;
const runCmd = { ...c, entity: (input: Record<string, unknown>) => `runs/${str(input['runId'])}` };
const guardrailsTopics = { ...q, topics: fixed('guardrails') };
const guardrailsCmd = { ...c, entity: one('guardrails', 'guardrails') };
const approvalCmd = {
  ...c,
  entity: (input: Record<string, unknown>) => `approvals/${str(input['approvalId'])}`,
};
const settingCmd = {
  ...c,
  entity: (input: Record<string, unknown>) => `settings/${str(input['key'])}`,
};

type TestPath = Extract<ProcedurePath, `test.${string}`>;
type RuntimeTable = Omit<Table, TestPath> & Partial<Pick<Table, TestPath>>;
export const PROCEDURES: RuntimeTable = {
  ...codeMeta,
  'providers.subscriptionOptions': { ...q, topics: fixed('providers', 'settings') },
  ...connectionMeta,
  ...contextDataMeta,
  ...workMeta,
  ...automationMeta,
  ...teamMeta,
  ...reportMeta,
  ...computerMeta,
  ...remoteMeta,
  ...releaseMeta,
  ...hostMeta,
  'system.ping': q,
  'system.info': q,
  'system.hello': q,
  'system.boot': q,
  'system.health': q,
  'system.activity': q,
  'system.leaveSafeMode': c,
  'system.permissions.list': { ...q, topics: fixed('app') },
  'system.permissions.request': c,
  'system.v1.version': q,
  'system.v1.metrics': q,
  'feed.changes': s,
  'streams.cancel': c,
  'streams.ack': c,
  'vault.status': { ...q, topics: fixed('vault') },
  'vault.setup': { ...secret, entity: one('vault', 'vault') },
  'vault.unlock': { ...secret, entity: one('vault', 'vault') },
  'vault.setRecoveryPassphrase': { ...secret, entity: one('vault', 'vault') },
  'vault.rekey': { ...secret, entity: one('vault', 'vault') },
  'vault.reset': vaultCmd,
  'secrets.list': { ...q, topics: fixed('vault') },
  'secrets.set': { ...secret, entity: one('vault', 'secrets') },
  'secrets.delete': vaultCmd,
  'secrets.setAllowOnHosts': vaultCmd,
  'secrets.reveal': secret,
  'secrets.copy': secret,
  'secrets.createForm': c,
  'secrets.submitRequested': secret,
  'secrets.cancelRequested': c,
  'folders.trust': vaultCmd,
  'folders.untrust': vaultCmd,
  'folders.list': { ...q, topics: fixed('vault') },
  'audit.list': q,
  'agents.list': { ...q, topics: fixed('agents') },
  'agents.get': { ...q, topics: agentTopic },
  'agents.activity': { ...q, topics: agentTopic },
  'agents.instructionVersions': { ...q, topics: agentTopic },
  'agents.templates': { ...q, topics: fixed('templates') },
  'agents.validate': { ...q, topics: fixed('agents') },
  'agents.draft': q,
  'agents.saveDraft': { ...c, entity: one('drafts', 'draft') },
  'agents.discardDraft': { ...c, entity: one('drafts', 'draft') },
  'agents.create': { ...c, entity: one('agents', '+create') },
  'agents.update': agentCmd,
  'agents.restoreInstructions': agentCmd,
  'agents.duplicate': { ...c, entity: one('agents', '+create') },
  'agents.pause': agentCmd,
  'agents.resume': agentCmd,
  'agents.archive': agentCmd,
  'agents.unarchive': agentCmd,
  'agents.delete': agentCmd,
  'agents.reorder': { ...c, entity: one('agents', '+order') },
  'agents.saveTemplate': { ...c, entity: one('templates', '+create') },
  'agents.renameTemplate': templateCmd,
  'agents.deleteTemplate': templateCmd,
  'agents.restoreTemplate': templateCmd,
  'onboarding.starterTeam': q,
  'onboarding.createTeam': { ...c, entity: one('agents', '+create') },
  'conversations.list': { ...q, topics: fixed('conversations') },
  'conversations.get': {
    ...q,
    topics: (input) => [`conversation:${str(input['id'])}`],
  },
  'conversations.create': { ...c, entity: one('conversations', '+create') },
  'conversations.update': conversationCmd,
  'conversations.markRead': conversationCmd,
  'conversations.markUnread': conversationCmd,
  'conversations.finish': conversationCmd,
  'conversations.archive': conversationCmd,
  'conversations.reopen': conversationCmd,
  'conversations.delete': conversationCmd,
  'settings.all': { ...q, topics: fixed('settings') },
  'settings.set': settingCmd,
  'settings.reset': { ...c, entity: one('settings', '+reset') },
  'settings.shortcuts': { ...q, topics: fixed('settings') },
  'settings.setShortcut': { ...c, entity: one('settings', 'shortcuts.overrides') },
  'settings.importLegacy': { ...c, entity: one('settings', '+legacy') },
  'settings.legacyReview': { ...q, topics: fixed('settings') },
  'settings.dismissLegacyReview': { ...c, entity: one('settings', '+legacy') },
  'profile.get': { ...q, topics: fixed('profile') },
  'profile.update': { ...c, entity: profileEntity },
  'profile.setAvatar': { ...contextDataMeta['profile.setAvatar'], entity: profileEntity },
  'profile.clearAvatar': { ...c, entity: profileEntity },
  'onboarding.status': { ...q, topics: fixed('settings') },
  'onboarding.complete': { ...c, entity: one('settings', 'onboarding') },
  'app.about': q,
  'app.revealPath': c,
  'app.chooseFolder': c,
  'search.query': { ...q, topics: fixed(...SEARCH_TOPICS) },
  'search.rebuild': c,
  'inbox.list': { ...q, topics: fixed('inbox') },
  'inbox.counts': { ...q, topics: fixed('inbox') },
  'inbox.latest': { ...q, topics: fixed('inbox') },
  'inbox.markRead': { ...c, entity: byId('inbox') },
  'inbox.markAllRead': { ...c, entity: one('inbox', '+all') },
  'inbox.clear': { ...c, entity: one('inbox', '+all') },
  'inbox.snooze': { ...c, entity: byId('inbox') },
  'inbox.unsnooze': { ...c, entity: byId('inbox') },
  'storage.stats': q,
  'storage.listBackups': q,
  'storage.backup': c,
  'storage.restore': c,
  'storage.deleteBackup': c,
  'storage.export': c,
  'storage.inspectImport': c,
  'storage.import': c,
  'storage.importAgents': c,
  'storage.lastImportReport': q,
  'storage.wipe': c,
  'storage.checkIntegrity': c,
  'storage.rebuildProjections': c,
  'storage.recount': c,
  'storage.clearCache': c,
  'jobs.watch': s,
  'app.storageStats': q,
  'providers.list': providerTopics,
  'providers.models': providerTopics,
  'providers.catalogue': providerTopics,
  'providers.profile': providerTopics,
  'providers.resolveEffort': providerTopics,
  'providers.defaults': providerTopics,
  'providers.modelUsage': { ...q, topics: fixed('providers', 'agents') },
  'providers.addConnection': { ...c, entity: one('providers', '+create') },
  'providers.updateConnection': { ...c, entity: byId('providers') },
  'providers.removeConnection': { ...c, entity: byId('providers') },
  'providers.addCredential': { ...c, entity: byConnection },
  'providers.updateCredential': { ...c, entity: byId('providers') },
  'providers.setDefaultCredential': { ...c, entity: byConnection },
  'providers.removeCredential': { ...c, entity: byId('providers') },
  'providers.test': c,
  'providers.syncModels': { ...c, entity: byConnection },
  'providers.setModelEnabled': {
    ...c,
    entity: (input) => `providers/${str(input['modelId'])}`,
  },
  'providers.discoverLocal': c,
  'providers.pullModel': c,
  'providers.pullProgress': s,
  'providers.cancelPull': c,
  'providers.refreshUsage': { ...c, entity: byConnection },
  'providers.setDefault': defaultsCmd,
  'providers.setFallback': defaultsCmd,
  'providers.setDefaultEffort': defaultsCmd,
  'providers.setModelOverride': catalogueCmd,
  'providers.setPriceOverride': catalogueCmd,
  'providers.refreshCatalogue': catalogueCmd,
  // M3 (contract 0.4): served by the real Core as packages land; the mock Core answers
  // `rpc.not_found` until R-a adds them to `MOCK_IMPLEMENTED`.
  'messages.list': { ...q, topics: conversationTopics() },
  'messages.around': { ...q, topics: conversationTopics() },
  'messages.search': { ...q, topics: conversationTopics() },
  'messages.versions': { ...q, topics: fixed('conversations') },
  'messages.react': c,
  'messages.delete': c,
  'sessions.list': { ...q, topics: conversationTopics() },
  'sessions.send': { ...c, entity: byConversation },
  'sessions.clear': { ...c, entity: byConversation },
  'sessions.rewind': { ...c, entity: byConversation },
  'sessions.rebuildProjection': c,
  'sessions.events': s,
  'runs.get': { ...q, topics: fixed('conversations') },
  'runs.listActive': { ...q, topics: fixed('conversations', 'agents') },
  'runs.liveFacts': { ...q, topics: fixed('conversations', 'agents') },
  'runs.stop': runCmd,
  'runs.pause': runCmd,
  'runs.resume': runCmd,
  'runs.promote': runCmd,
  'runs.removeQueued': runCmd,
  'runs.retry': c,
  'queue.continue': { ...c, entity: byConversation },
  'conversations.fork': c,
  'conversations.switchModel': conversationCmd,
  'conversations.export': conversationCmd,
  'chat.slashCommands': { ...q, topics: conversationTopics('tools', 'skills', 'agents') },
  'tools.list': { ...q, topics: fixed('tools') },
  'tools.get': { ...q, topics: fixed('tools') },
  'tools.forSession': { ...q, topics: fixed('tools', 'conversations') },
  'tools.setOverride': { ...c, entity: (input) => `tools/${str(input['name'])}` },
  'toolCalls.get': { ...q, topics: fixed('conversations') },
  'toolCalls.output': { ...q, topics: fixed('conversations') },
  'shellJobs.list': {
    ...q,
    topics: (input) => {
      const id = str(input['sessionId']);
      return id.startsWith('ses_') ? [`jobs:${id}`] : ['tools'];
    },
  },
  'shellJobs.kill': c,
  'shellJobs.output': s,
  'toolInputs.answer': c,
  'guardrails.state': guardrailsTopics,
  'guardrails.rules': guardrailsTopics,
  'guardrails.egress': guardrailsTopics,
  'guardrails.budgets': { ...q, topics: fixed('guardrails', 'usage') },
  'guardrails.enforcement': { ...q, topics: fixed('guardrails', 'agents', 'vault') },
  'guardrails.explain': guardrailsTopics,
  'guardrails.audit': guardrailsTopics,
  'guardrails.createRule': guardrailsCmd,
  'guardrails.updateRule': guardrailsCmd,
  'guardrails.deleteRule': guardrailsCmd,
  'guardrails.confirmRule': guardrailsCmd,
  'guardrails.addEgressHost': guardrailsCmd,
  'guardrails.removeEgressHost': guardrailsCmd,
  'guardrails.setBudget': guardrailsCmd,
  'guardrails.removeBudget': guardrailsCmd,
  'guardrails.setLimits': guardrailsCmd,
  'guardrails.setAllowUnsandboxed': guardrailsCmd,
  'guardrails.clearFileTaint': guardrailsCmd,
  'guardrails.engageKillSwitch': guardrailsCmd,
  'guardrails.releaseKillSwitch': guardrailsCmd,
  'guardrails.reviewIntegrity': guardrailsCmd,
  'approvals.list': guardrailsTopics,
  'approvals.get': guardrailsTopics,
  'approvals.answer': approvalCmd,
  'approvals.retry': approvalCmd,
  'approvals.continueWithout': approvalCmd,
  // L03 §3 click-to-load remote images (M3 closing).
  'links.preview': c,
  'media.blockedRedirect': q,
  'media.allowOnce': c,
  'media.addHost': vaultCmd,
  'media.removeHost': vaultCmd,
  'media.listHosts': { ...q, topics: fixed('vault') },
  'agents.live': s,
  'usage.today': { ...q, topics: fixed('usage') },
  'status.snapshot': { ...q, topics: fixed('status') },
  'status.watch': s,
  'status.setFocus': c,
  'status.setVisibility': c,
  'needsYou.list': { ...q, topics: fixed('inbox') },
  'needsYou.count': { ...q, topics: fixed('inbox') },
  'system.v1.listRuns': q,
  'system.v1.stopRuns': c,
  ...(__KODA_TEST_HOOKS__
    ? ({
        'test.fakeModel.load': c,
        'test.fakeModel.calls': q,
        'test.crash': c,
      } satisfies Pick<Table, TestPath>)
    : {}),
};

export const PROCEDURE_PATHS = Object.keys(PROCEDURES) as ProcedurePath[];

export function isProcedurePath(path: string): path is ProcedurePath {
  return Object.hasOwn(PROCEDURES, path);
}

export function rendererMeta(path: ProcedurePath): RendererMeta {
  const entry = PROCEDURES[path];
  if (!entry) throw new KodaError('rpc.not_found');
  return entry;
}

/** The feed topics a query entry depends on. */
export function topicsOf(path: ProcedurePath, input: unknown): readonly string[] {
  const topics = rendererMeta(path).topics;
  return topics ? topics(asRecord(input)) : [];
}

/** The `topicEntity` a command changes (per-entity serialisation, L30 §5.4 rule 6). */
export function commandEntity(path: ProcedurePath, input: unknown): string {
  const entity = rendererMeta(path).entity;
  const data = asRecord(input);
  if (entity) return entity(data);
  if (Object.hasOwn(codeMeta, path)) {
    const key =
      data['worktreeId'] ??
      data['repoId'] ??
      data['id'] ??
      data['credentialId'] ??
      data['scope'] ??
      data['kind'] ??
      data['runtime'];
    return path.split('.')[0] + '/' + (str(key) || 'collection');
  }
  if (Object.hasOwn(connectionMeta, path)) {
    const group = path.split('.')[0];
    const key = data['serverId'] ?? data['id'] ?? data['flowId'] ?? data['kind'];
    return group + '/' + (str(key) || 'collection');
  }
  if (Object.hasOwn(contextDataMeta, path)) return contextEntity(path, data);
  return workEntity(path, data) ?? 'procedure/' + path;
}

/** The row an M7 command changes: commands on one row wait for each other, a list only for itself. */
function workEntity(path: string, data: Record<string, unknown>): string | undefined {
  const group = path.split('.')[0];
  if (Object.hasOwn(workMeta, path)) {
    // Every workflow command answers with the whole workflow, so they share one queue.
    if (group === 'workflow') return 'workflow/workflow';
    return group + '/' + (str(data['id'] ?? data['eventId']) || '+' + path);
  }
  if (Object.hasOwn(automationMeta, path)) {
    if (group === 'eventSubscriptions' || group === 'bridge') {
      return 'integrations/' + (str(data['id'] ?? data['accountId']) || '+' + path);
    }
    // One table holds automations and routines (R4105).
    return 'automations/' + (str(data['id'] ?? data['runId']) || '+' + path);
  }
  if (Object.hasOwn(teamMeta, path)) {
    if (group === 'workers') return 'workers/' + str(data['workerId']);
    if (group === 'channels') {
      return 'conversations/' + (str(data['conversationId']) || '+' + path);
    }
  }
  return undefined;
}

function contextEntity(path: string, data: Record<string, unknown>) {
  const group = path.split('.')[0];
  // The queue key is distinct from the scoped feed key. A command result only
  // contains the changed row, never the entire list or the complete detail.
  const ids = data['ids'];
  const id =
    data['id'] ??
    data['uploadId'] ??
    data['importId'] ??
    data['skillId'] ??
    data['messageId'] ??
    data['conversationId'] ??
    (Array.isArray(ids) ? ids[0] : undefined) ??
    data['agentId'];
  return group + '/' + (str(id) || '+' + path);
}
export function asRecord(input: unknown): Record<string, unknown> {
  return typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {};
}
