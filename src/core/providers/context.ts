import { parseEventPayload, type EventName } from '@koda/contracts/events';
import type { Principal } from '@koda/contracts/principal';
import type { ChangeEntry, ChangeFeed, Db, EventStore, JsonValue, WriteTx } from '../db';
import {
  KodaError,
  type BusEventName,
  type Clock,
  type DomainBus,
  type DomainEvents,
  type IdGenerator,
  type Logger,
} from '../kernel';
import type {
  CliAccess,
  AgentModelRefs,
  CatalogueLookup,
  DefaultsHooks,
  PriceLookup,
  ProviderNet,
  ProviderSecrets,
  ProviderSettings,
  PullJobs,
  SecretInfo,
} from './ports';
import type { ProviderStore } from './store';

/** In-memory facts of this boot (L04 §4.2): never persisted, rebuilt by tests and discovery. */
export interface BootState {
  /** Credentials whose key passed a test in this boot (a draft test of the same Secure Form). */
  okThisBoot: Set<string>;
  /** Secure Forms whose draft test succeeded in this boot (onboarding: test, then add). */
  okForms: Set<string>;
  /** Local connections: did the server answer the last discovery round or probe. */
  localAnswered: Map<string, boolean>;
}

/** What every operation of the module shares (built once by `createProviders`). */
export interface ProvidersContext {
  db: Db;
  feed: ChangeFeed;
  events: EventStore;
  bus: DomainBus;
  clock: Clock;
  ids: IdGenerator;
  logger: Logger;
  store: ProviderStore;
  cli?: CliAccess;
  secrets: ProviderSecrets;
  secretInfo: SecretInfo;
  net: ProviderNet;
  catalogue: CatalogueLookup;
  prices: PriceLookup;
  agents: AgentModelRefs;
  defaults: DefaultsHooks;
  jobs: PullJobs;
  settings: ProviderSettings;
  /** L03 §5.14: the stored `rotate_on_limit` consent verifies now (absent: trusted as stored). */
  rotationConsent?: ((credentialId: string) => boolean) | undefined;
  /** Mark the credential rows removed in this transaction as a system delete (L03 §5.14). */
  removeConsents?(tx: WriteTx, ids: readonly string[], by: Principal): void;
  userTestPassed?(credentialId: string): void;
  boot: BootState;
  /** Work started after a command commits (the system test after a key save, a first sync). */
  background(task: () => Promise<unknown>): void;
}

/** The `providers` change of a command (L04 §3: every command publishes `providers`). */
export function providersChange(entityId: string | null = null): ChangeEntry {
  return { topic: 'providers', entityId, op: 'invalidate' };
}

/** Appends a catalogued, persisted domain event (L18 §2.6) inside `tx`. */
export function emitStored(
  ctx: ProvidersContext,
  tx: WriteTx,
  name: EventName,
  principal: Principal,
  payload: Record<string, JsonValue>,
  entity: { kind: string; id: string },
): void {
  const parsed = parseEventPayload(name, payload);
  if (!parsed.success) throw new KodaError('core.internal', { detail: `bad ${name} payload` });
  ctx.events.append(tx, {
    name,
    principal,
    payload: parsed.data as Record<string, JsonValue>,
    entityKind: entity.kind,
    entityId: entity.id,
  });
}

/** Emits a bus-only event once `tx` commits (never on a rollback). */
export function emitAfterCommit<N extends BusEventName>(
  ctx: ProvidersContext,
  tx: WriteTx,
  name: N,
  payload: DomainEvents[N],
): void {
  tx.afterCommit(() => {
    try {
      ctx.bus.emit(name, payload);
    } catch (error) {
      ctx.logger.error('provider event not emitted', { name, error });
    }
  });
}

/** True when a SQLite UNIQUE constraint failed. */
export function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code: unknown }).code === 'SQLITE_CONSTRAINT_UNIQUE'
  );
}
