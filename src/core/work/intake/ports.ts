import type { EventScope, EventScopeKind } from '@koda/contracts/entities/automation-trigger';
import type { EventNeed, SubscriptionScheme } from '@koda/contracts/entities/event-sources';
import type { Principal } from '@koda/contracts/principal';
import type { ChangeFeed, Db, EventPublisher, KernelMeta, StoredEvent, WriteTx } from '../../db';
import type { Clock, IdGenerator, Logger } from '../../kernel';
import type { ExternalStarts } from '../automations';
import type { ListenerRoutes } from '../listener';

/** What the event intake needs and what a source of events implements (L18 §5.7). */

/** One watched resource of one account. Whoever asks for it shares its poll and its webhook. */
export interface EventResource {
  source: string;
  accountId: string;
  /** As the source names it: `repo:<rep_id>`, `linear-team:<id>`. */
  resource: string;
}

export interface EventActor {
  id: string;
  name?: string;
}

export type FieldValue = string | number | boolean | null;

interface Observed {
  /** Vendor time of the change in ms, null when its record gives none. */
  occurredAt: number | null;
  actor: EventActor | null;
  /** The narrowest resource it belongs to, which triggers are matched with. */
  resource: string;
  /** The vendor item itself. `id` is also what `vendor_writes` knows it by. */
  item: { kind: string; id: string; key?: string; url?: string };
  /** The conversation it is part of (§5.8). */
  thread: string | null;
  title?: string;
  url?: string;
  /** The names a filter can use, as the catalogue lists them. */
  fields: Readonly<Record<string, FieldValue | readonly string[]>>;
  /** The vendor's own object. */
  raw: unknown;
  /** The run that made it, for a source that keeps this itself. */
  causedByRunId?: string;
}

/** Something that happens once and has a vendor id of its own. */
export interface VendorOccurrence extends Observed {
  kind: 'occurrence';
  event: string;
  /** Built from vendor ids only, so it is the same on every path and receiver (§5.7.3 step 2). */
  key: string;
}

/** The state of an item. The intake compares it with the last one (§5.7.3 step 3). */
export interface VendorItem extends Observed {
  kind: 'item';
  state: Readonly<Record<string, FieldValue>>;
  /** Orders observations: higher is newer. Null when the vendor has nothing to compare. */
  version: string | null;
  /** The values before this observation, for the fields that the vendor's record says changed. */
  previous?: Readonly<Record<string, FieldValue>>;
  /** The vendor's id of the one change that set a field. It makes the key shared. */
  changeIds?: Readonly<Record<string, string>>;
}

export type VendorEvent = VendorOccurrence | VendorItem;

/** What the enabled triggers and links ask of a resource. */
export interface EventInterest {
  events: ReadonlySet<string>;
  /** Extra vendor queries of the scopes, such as a mail search. */
  queries: readonly string[];
}

export interface PollResult {
  /** Oldest first. */
  events: readonly VendorEvent[];
  cursor: string;
  /** Not before this time, by the vendor's rate limit. 0 when it has no opinion. */
  nextPollAt: number;
  /** The vendor no longer has what followed the cursor, so the position was set anew. */
  gap?: boolean;
}

/** A delivery whose signature is verified and whose body is parsed. */
export interface VerifiedDelivery {
  id: string;
  headers: Readonly<Record<string, string | undefined>>;
  body: unknown;
  /** The poll position, for a source that reads the item again. */
  cursor: string | null;
}

export interface HookRequestInput {
  url: string;
  /** Read at the moment of the call. */
  secretRef: string;
  events: readonly string[];
}

export interface EventSource {
  /** Changes after `cursor`. With a null cursor the items it returns are kept and not told. */
  poll(
    resource: EventResource,
    cursor: string | null,
    signal: AbortSignal,
    interest: EventInterest,
  ): Promise<PollResult>;
  ingest(
    resource: EventResource,
    delivery: VerifiedDelivery,
    signal: AbortSignal,
  ): Promise<readonly VendorEvent[]>;
  /** The item as it is now. Only for a source whose observations have no version. */
  read?(resource: EventResource, itemId: string, signal: AbortSignal): Promise<VendorItem | null>;
  registerHook?(
    resource: EventResource,
    hook: HookRequestInput,
    signal: AbortSignal,
  ): Promise<{ vendorHookId: string; /** Made by the vendor. */ secret?: string }>;
  updateHook?(
    resource: EventResource,
    hook: HookRequestInput & { vendorHookId: string },
    signal: AbortSignal,
  ): Promise<void>;
  removeHook?(resource: EventResource, vendorHookId: string, signal: AbortSignal): Promise<void>;
}

/** A source with a connection of its own: events arrive while it is open. */
export interface EventStream {
  /**
   * Resolves when the connection ends, rejects when it fails. `emit` stores the events, together
   * with the position to continue from.
   */
  run(
    account: Pick<EventResource, 'source' | 'accountId'>,
    interest: EventInterest & { cursor: string | null },
    emit: (events: readonly VendorEvent[], cursor: string) => Promise<void>,
    signal: AbortSignal,
  ): Promise<void>;
}

export interface EventDefinition {
  name: string;
  fields: readonly string[];
  scope: EventScopeKind | null;
  /** A creation or a message, which a run of Koda can have caused (§5.12). */
  created?: boolean;
}

export interface ItemChange {
  field: string;
  from: FieldValue;
  to: FieldValue;
}

/** One row of the table of §5.7.1. */
export interface SourceDefinition {
  source: string;
  events: readonly EventDefinition[];
  /** The source also takes names that are not listed. */
  anyEvent?: boolean;
  paths: { poll: boolean; webhook: boolean };
  /** Absent: the source is listed, and nothing reads it yet. */
  adapter?: EventSource;
  stream?: EventStream;
  minPollSeconds?: number;
  /** No record of the vendor says what changed, so the first look at an item tells nothing. */
  changesFromSecondObservation?: boolean;
  /** What this account lacks before events arrive. */
  needs?(accountId: string): EventNeed | undefined;
  /** The resources to watch for a trigger. No scope ids: every one of that kind. */
  resources?(accountId: string, event: string, scope: EventScope | null): readonly string[];
  /** The event a changed field stands for, null when nobody can ask for it. */
  changed?(change: ItemChange): string | null;
  webhook?: {
    scheme: SubscriptionScheme;
    /**
     * True when a digest published by the vendor was reproduced with it. A preset without one is
     * not offered: its triggers poll (§5.7.1).
     */
    recorded: boolean;
    /** Who chooses the secret of a hook the user pastes. `account`: it came with the account. */
    secret: 'koda' | 'vendor' | 'account';
    /** The vendor's hook is made through its API. */
    koda: boolean;
  };
}

/**
 * What takes a whole delivery instead of the events in it: the chat bridge of WhatsApp (R4305). An
 * account of its source needs the webhook, whether or not a trigger watches it.
 */
export interface DeliveryReceiver {
  /** The key that signs the deliveries of the account. */
  secret(accountId: string, signal: AbortSignal): Promise<string>;
  /** Runs in the transaction that reserves the delivery: it stores, and calls nobody. */
  receive(tx: WriteTx, accountId: string, body: unknown): void;
}

export interface AccountFacts {
  id: string;
  integrationId: string;
  status: 'connected' | 'expired' | 'error';
  isDefault: boolean;
}

export interface RunFacts {
  automationId: string | null;
  chainDepth: number;
  endedAt: number | null;
}

/** A task link that follows a resource (L17). */
export interface LinkInterest extends EventResource {
  /** Null for an issue that was imported alone. */
  linkId: string | null;
  events: readonly string[];
}

/** The events of Koda itself that a trigger may name (§5.7). */
export type KodaEvent = StoredEvent<
  | 'task.created'
  | 'task.status_changed'
  | 'task.assigned'
  | 'run.failed'
  | 'automation.run_failed'
  | 'integration.account_expired'
>;

export interface KodaFacts {
  item: { kind: string; id: string };
  title?: string;
  fields: Readonly<Record<string, FieldValue>>;
  /** The automation whose run did it, and the depth an event of it has (§5.12). */
  cause: { automationId: string | null; chainDepth: number } | null;
}

export interface EventPayloads {
  /** Writes the file and makes `owner` hold it. */
  put(owner: string, json: string): Promise<string>;
  /** Undefined when it is gone. */
  read(blobId: string): unknown;
  share(tx: WriteTx, blobId: string, owner: string): void;
  drop(tx: WriteTx, blobId: string, owner: string): void;
  /** Lets go of everything the intake holds for an owner that `keep` does not know. */
  sweep(keep: (owner: string) => boolean): void;
}

export interface SubscriptionSecrets {
  create(subscriptionId: string, principal: Principal): Promise<string>;
  /** A value the vendor made. */
  store(subscriptionId: string, value: string, principal: Principal): Promise<string>;
  /** Throws `vault.locked` or `secret.not_found`. */
  read(ref: string): string;
  claim(tx: WriteTx, formId: string, subscriptionId: string): string;
  remove(tx: WriteTx, subscriptionId: string, principal: Principal): void;
}

export interface IntakeSettings {
  pollSeconds(): number;
  reconcileMinutes(): number;
}

export interface EventIntakeDeps {
  db: Db;
  clock: Clock;
  ids: IdGenerator;
  feed: ChangeFeed;
  publisher: EventPublisher;
  logger: Logger;
  meta: KernelMeta;
  settings: IntakeSettings;
  sources: readonly SourceDefinition[];
  /** By source: who takes deliveries that are messages of a chat and no events. */
  chats?: Readonly<Record<string, DeliveryReceiver>>;
  accounts: {
    get(id: string): AccountFacts | undefined;
    list(): readonly AccountFacts[];
    /** The vendor user the account writes as. */
    actorOf(id: string): string | null;
  };
  automations: ExternalStarts;
  links: {
    interests(): readonly LinkInterest[];
    /** The resource has a position now, and what changed before it was told to nobody. */
    missed?(tx: WriteTx, resource: EventResource): void;
  };
  runs: { get(runId: string): RunFacts | undefined };
  /** Null when what the event is about is gone. */
  koda: { describe(event: KodaEvent): KodaFacts | null };
  payloads: EventPayloads;
  secrets: SubscriptionSecrets;
  listener: ListenerRoutes;
  /** 32 random bytes in base64url. */
  token(): string;
  /** Other computers that events are delivered to. Absent: only this one. */
  receivers?: EventReceivers | undefined;
}

export type ReceiverResource = EventResource & {
  /** `event_subscriptions.receiver`; `desktop` is this computer. */
  receiver: string;
  events: string[];
};
export interface EventReceivers {
  /** The public address of its listener; null while there is none. */
  base(receiver: string): string | null;
  wanted(): ReceiverResource[];
}
