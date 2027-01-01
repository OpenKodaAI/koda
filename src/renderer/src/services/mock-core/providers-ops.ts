import { KodaError } from '@koda/contracts/errors';
import type { Role } from '@koda/contracts/entities/model';
import type { ProviderBrand } from '@koda/contracts/entities/provider';
import type { Model as LegacyModel } from '@/domain';
import { catalogueEntries, modelRow } from './providers-seed';
import type { Agent } from '@koda/contracts/entities/agent';
import type {
  ConnectionId,
  MockConnection,
  MockCredential,
  MockModel,
  MockProviders,
  ModelId,
  ScriptedOutcome,
} from './providers-state';
import type { MockState } from './state';

/** L04 §5.12 caps. */
export const LIMITS = { connections: 64, credentials: 8, enabledModels: 200, firstEnable: 6 };

export function limitReached(limit: string): never {
  throw new KodaError('provider.limit_reached', { params: { limit } });
}

/** What a connection's source lists (§5.1): the catalogue, or its local server's models. */
function listing(providers: MockProviders, connection: MockConnection): LegacyModel[] {
  const catalogue = catalogueEntries(connection.brand);
  if (connection.brand !== 'ollama') return catalogue;
  const server = providers.localServers.find((row) => row.brand === connection.brand);
  const slugs = server?.slugs ?? [];
  return slugs.map(
    (slug) =>
      catalogue.find((model) => model.slug === slug) ?? {
        id: slug,
        providerId: connection.id,
        name: slug,
        slug,
        contextWindow: 8_192,
        inputPricePerMTok: 0,
        outputPricePerMTok: 0,
        capabilities: ['tools'],
        enabled: true,
        tier: 'local',
        efforts: [],
        available: true,
        profileSource: 'local-server',
        kind: 'chat',
      },
  );
}

/** §5.4 step 4: on first connect enable up to 6 non-deprecated flagship/balanced/fast models. */
function firstEnable(brand: ProviderBrand, rows: MockModel[]): number {
  const pick =
    brand === 'openrouter'
      ? []
      : brand === 'ollama'
        ? rows
        : rows
            .filter((row) => row.profile.tier !== 'local' && !row.profile.deprecated)
            .slice(0, LIMITS.firstEnable);
  let changed = 0;
  for (const row of pick) {
    if (row.enabled) continue;
    row.enabled = true;
    changed += 1;
  }
  return changed;
}

/**
 * Model sync (L04 §5.4): upsert the listed slugs, mark unlisted rows `available = false`, enable
 * on first connect only. The first connect is the first sync while the connection is `connected`:
 * an earlier sync (no credential yet) writes rows disabled and does not use it up, and the first
 * connect enables those rows too and fills unset `chat`/`coding` (§5.8, R99). Idempotent: an
 * unchanged listing changes nothing.
 */
export function syncConnection(
  providers: MockProviders,
  connection: MockConnection,
  now: number,
): { added: number; removed: number; updated: number } {
  const listed = listing(providers, connection);
  const existing = providers.modelsOf(connection.id);
  const connected = providers.status(connection) === 'connected';
  const first = connected && connection.modelsSyncedAt === null;
  let added = 0;
  let removed = 0;
  let updated = 0;
  const current: MockModel[] = [];
  for (const model of listed) {
    const id = `${connection.id}:${model.slug}`;
    const row = existing.find((candidate) => candidate.id === id);
    if (!row) {
      const next = modelRow(connection.id, connection.brand, model, false);
      providers.applyOverride(next);
      providers.models.push(next);
      current.push(next);
      added += 1;
    } else {
      current.push(row);
      if (!row.available) {
        row.available = true;
        updated += 1;
      }
    }
  }
  for (const row of existing) {
    if (row.available && !listed.some((model) => `${connection.id}:${model.slug}` === row.id)) {
      row.available = false;
      removed += 1;
    }
  }
  if (first) {
    updated += firstEnable(connection.brand, current);
    fillDefaults(providers, connection.id);
  }
  if (connected) connection.modelsSyncedAt = now;
  return { added, removed, updated };
}

/** L04 §5.8: the first enabled flagship of a connection, else its first enabled model. */
function flagshipOf(providers: MockProviders, connectionId: string): MockModel | undefined {
  const enabled = providers.modelsOf(connectionId).filter((row) => row.enabled && row.available);
  return enabled.find((row) => row.profile.tier === 'flagship') ?? enabled[0];
}

/**
 * Fill null `chat` and `coding` defaults with the connection's first enabled flagship (§5.8,
 * R99): on its first connect, after the user enables a model on it while it is connected, and
 * after a passing test. Roles already set stay.
 */
export function fillDefaults(providers: MockProviders, connectionId: string): boolean {
  const model = flagshipOf(providers, connectionId);
  if (!model) return false;
  let changed = false;
  for (const role of ['chat', 'coding'] as const) {
    if (providers.defaults[role] === null) {
      providers.defaults = { ...providers.defaults, [role]: model.id };
      changed = true;
    }
  }
  return changed;
}

/**
 * After a connection or its models go away (§5.8): `chat`/`coding` re-resolve to the first
 * flagship of the first connected connection, `fast`/`title` and the fallback become null.
 */
export function reresolveDefaults(providers: MockProviders): void {
  const exists = (id: string | null) =>
    id !== null && providers.models.some((row) => row.id === id);
  const next = { ...providers.defaults, fallback: { ...providers.defaults.fallback } };
  const firstConnected = providers.connections.find(
    (row) => providers.status(row) === 'connected' && flagshipOf(providers, row.id),
  );
  const replacement = firstConnected
    ? (flagshipOf(providers, firstConnected.id)?.id ?? null)
    : null;
  for (const role of ['chat', 'coding', 'fast', 'title'] as Role[]) {
    if (exists(next[role])) continue;
    next[role] = role === 'chat' || role === 'coding' ? replacement : null;
  }
  if (!exists(next.fallback.modelId)) next.fallback.modelId = null;
  providers.defaults = next;
}

/**
 * L10 §6 `modelStatus` as the Core's catalogue answers it: `missing` without a chosen model or
 * when the model is gone, disabled or on another connection; `provider-disconnected` while its
 * connection is not connected; else `ok`.
 */
export function modelStatusOf(
  providers: MockProviders,
  providerId: string | null,
  modelId: string | null,
): Agent['modelStatus'] {
  if (providerId === null || modelId === null) return 'missing';
  const row = providers.models.find((candidate) => candidate.id === modelId);
  if (!row || !row.available || !row.enabled || row.connectionId !== providerId) return 'missing';
  const connection = providers.connections.find((candidate) => candidate.id === providerId);
  return connection && providers.status(connection) === 'connected'
    ? 'ok'
    : 'provider-disconnected';
}

/**
 * The model an agent without one runs on (L10 §5.10, L04 §5.8): the `chat` default when it is
 * usable, else the first flagship of the first connected connection; null without either.
 */
export function defaultChat(
  providers: MockProviders,
): { providerId: ConnectionId; modelId: ModelId } | null {
  const stored = providers.models.find((row) => row.id === providers.defaults.chat);
  if (stored && modelStatusOf(providers, stored.connectionId, stored.id) === 'ok')
    return { providerId: stored.connectionId, modelId: stored.id };
  for (const connection of providers.connections) {
    if (providers.status(connection) !== 'connected') continue;
    const model = flagshipOf(providers, connection.id);
    if (model) return { providerId: connection.id, modelId: model.id };
  }
  return null;
}

/** Agents whose credential pin is one of `credentialIds` (L04 §5.2). */
export function pinnedAgents(state: MockState, credentialIds: readonly string[]) {
  return state.agents.filter(
    (agent) => agent.credentialId !== null && credentialIds.includes(agent.credentialId),
  );
}

/** Clears the pins of `agents` (forced removal) and returns their ids. */
export function unpin(state: MockState, credentialIds: readonly string[]): `agt_${string}`[] {
  const agents = pinnedAgents(state, credentialIds);
  for (const agent of agents) state.putAgent({ ...agent, credentialId: null });
  return agents.map((agent) => agent.id);
}

/** The latency the mock reports for a successful test (M2 breakdown §3 R-a). */
export const MOCK_TEST_LATENCY_MS = 420;

/**
 * §4.1, §4.2: auth → `error`; a transient failure leaves an `ok` credential `ok` and an
 * `untested` one `untested`; `signed-out` leaves only on a pass.
 */
export function applyTest(credential: MockCredential, outcome: ScriptedOutcome, at: string): void {
  credential.lastTestedAt = at;
  if (outcome === 'ok') {
    credential.status = 'ok';
    credential.lastError = null;
    credential.latencyMs = MOCK_TEST_LATENCY_MS;
    return;
  }
  const code = outcome === 'auth' ? 'provider.auth_failed' : 'provider.timeout';
  // As the Core's `afterTest`: `signed-out` leaves only on a pass; a timeout is transient.
  const keeps =
    credential.status === 'signed-out' ||
    (outcome === 'timeout' && (credential.status === 'ok' || credential.status === 'untested'));
  if (!keeps) credential.status = 'error';
  credential.lastError = code;
}

/**
 * After a test of `credential` (L04 §4.1, §5.4, R99): a pass fills unset `chat`/`coding` from
 * the connection when it is connected, and a connection never synced whose default credential
 * passed gets its first sync ("on connect").
 */
export function afterTest(
  providers: MockProviders,
  credential: MockCredential,
  outcome: ScriptedOutcome,
  now: number,
): void {
  if (outcome !== 'ok') return;
  const connection = providers.connection(credential.connectionId);
  if (providers.status(connection) === 'connected') fillDefaults(providers, connection.id);
  if (connection.modelsSyncedAt === null && connection.defaultCredentialId === credential.id)
    syncConnection(providers, connection, now);
}
