import type { ModelDefaults, Role } from '@koda/contracts/entities/model';
import { KodaError } from '../kernel';
import type { DirectoryModel, PolicyDirectory, ResolvedRole, RoleInstallation } from './ports';

export interface ResolveDeps {
  dir: PolicyDirectory | null;
  defaults: () => ModelDefaults;
  pin(modelId: string): string | null;
  reachable: (fromModelId: string, toModelId: string) => boolean;
}

type Candidate = DirectoryModel & Pick<ResolvedRole, 'cli'>;
type Qualify = (model: DirectoryModel) => Candidate | undefined;
const ONE_SHOT: ReadonlySet<Role> = new Set(['fast', 'title']);

function verified(dir: PolicyDirectory, credentialId: string, connectionId: string) {
  try {
    const facts = dir.facts?.(credentialId, null);
    if (!facts?.oneShot || !facts.revision || !facts.version || facts.hostId !== null) return;
    if (facts.credentialId !== credentialId || facts.connectionId !== connectionId) return;
    const kind = facts.installation;
    const runtime = kind === 'grok' || kind.startsWith('acp:') ? 'acp' : kind;
    if (facts.runtime === runtime) return facts;
  } catch {
    // Missing, revoked or not detected in this boot. Never try a different credential.
  }
}

/** A grant for one CLI account cannot authorize a replacement on the same model. */
export function sameRole(expected: ResolvedRole, current: ResolvedRole | null): boolean {
  return (
    current?.modelId === expected.modelId &&
    current.runtime === expected.runtime &&
    current.cli?.credentialId === expected.cli?.credentialId &&
    current.cli?.installation === expected.cli?.installation &&
    current.cli?.revision === expected.cli?.revision
  );
}

function credentialOf(deps: ResolveDeps, model: DirectoryModel) {
  const { dir } = deps;
  const connection = dir?.connection(model.connectionId);
  if (!dir || !connection || connection.enabled === false) return;
  const id = deps.pin(model.id) ?? connection.defaultCredentialId;
  if (id === null) return connection.source === 'subscription' ? undefined : null;
  const credential = dir.credential(id);
  if (credential?.id === id && credential.connectionId === model.connectionId) return credential;
}

/** One synchronous resolution can visit many flagships sharing an installation. */
function oneShot(deps: ResolveDeps): Qualify {
  const installations = new Map<string, RoleInstallation | undefined>();
  return (model) => {
    const { dir } = deps;
    const credential = credentialOf(deps, model);
    if (!dir || credential === undefined) return;
    if (credential?.source !== 'subscription') {
      if (credential?.status === 'error' || credential?.status === 'signed-out') return;
      return model.runtime === 'native' ? model : undefined;
    }
    if (credential.status !== 'ok') return;
    if (!installations.has(credential.id))
      installations.set(credential.id, verified(dir, credential.id, model.connectionId));
    const facts = installations.get(credential.id);
    if (!facts || (model.runtime !== 'native' && model.runtime !== facts.runtime)) return;
    const { credentialId, installation, revision, runtime } = facts;
    return { ...model, runtime, cli: { credentialId, installation, revision } };
  };
}

function usable(model: DirectoryModel | undefined): model is DirectoryModel {
  return !!model?.enabled && model.available && model.kind === 'chat';
}

function candidate(deps: ResolveDeps, id: string | null, qualify: Qualify, exclude?: string) {
  const model = id === null ? undefined : deps.dir?.model(id);
  if (!usable(model) || model.connectionId === exclude) return;
  if (deps.dir?.connection(model.connectionId)?.status === 'connected') return qualify(model);
}

function firstFlagship(dir: PolicyDirectory | null, qualify: Qualify, exclude?: string) {
  if (!dir) return;
  for (const connection of dir.connections()) {
    if (connection.id === exclude || connection.status !== 'connected') continue;
    for (const model of dir.models(connection.id)) {
      if (model.tier !== 'flagship' || !usable(model)) continue;
      const found = qualify(model);
      if (found) return found;
    }
  }
}

/** The §5.8 chain without a boundary. Exclude the connection being removed. */
export function chain(deps: ResolveDeps, role: Role, exclude?: string) {
  const stored = deps.defaults();
  const qualify: Qualify = ONE_SHOT.has(role) ? oneShot(deps) : (model) => model;
  const candidates = role === 'chat' ? [stored.chat] : [stored[role], stored.chat];
  for (const id of candidates) {
    const model = candidate(deps, id, qualify, exclude);
    if (model) return model;
  }
  return firstFlagship(deps.dir, qualify, exclude);
}

function boundary(deps: ResolveDeps, role: Role, forModelId: string) {
  const stored = deps.defaults();
  const qualify = oneShot(deps);
  // An explicit desktop choice is consent for this role alone. Fall-through still needs reach.
  const explicit = candidate(deps, stored[role], qualify);
  if (explicit) return explicit;
  const chat = candidate(deps, stored.chat, qualify);
  if (chat && deps.reachable(forModelId, chat.id)) return chat;
  const flagship = firstFlagship(deps.dir, qualify);
  if (flagship && deps.reachable(forModelId, flagship.id)) return flagship;
  return candidate(deps, forModelId, qualify);
}

export function resolveRole(
  deps: ResolveDeps,
  role: Role,
  opts: { forModelId?: string } = {},
): ResolvedRole | null {
  const model =
    ONE_SHOT.has(role) && opts.forModelId !== undefined
      ? boundary(deps, role, opts.forModelId)
      : chain(deps, role);
  if (model)
    return { modelId: model.id, runtime: model.runtime, ...(model.cli ? { cli: model.cli } : {}) };
  if (ONE_SHOT.has(role)) return null;
  throw new KodaError('provider.no_model');
}
