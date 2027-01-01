import type { SecretOwnerKind } from '@koda/contracts/entities/vault';
import {
  isAuditEvent,
  parseEventPayload,
  type EventName,
  type EventPayload,
} from '@koda/contracts/events';
import type { Principal } from '@koda/contracts/principal';
import type { ChangeEntry, EventStore, JsonValue, WriteTx } from '../db';
import { KodaError } from '../kernel';
import type { SecretRedactor } from './ports';

/** The L03 events this module writes (§3.2). */
export type SecretsEventName = Extract<
  EventName,
  | `secret.${string}`
  | `vault.${string}`
  | `folder.${string}`
  | `media.${string}`
  | `secure_form.${string}`
>;

export interface Emitter {
  emit<N extends SecretsEventName>(
    tx: WriteTx,
    name: N,
    principal: Principal,
    payload: EventPayload<N>,
    entity?: { kind: string; id: string },
  ): void;
}

/**
 * Writes L03's domain events: the payload is checked against the catalogue (ids, kinds, labels,
 * never values) and passed through the redactor before it is stored (§5.6), with `audit = 1`.
 */
export function createEmitter(deps: { events: EventStore; redactor: SecretRedactor }): Emitter {
  return {
    emit(tx, name, principal, payload, entity) {
      const parsed = parseEventPayload(name, payload);
      if (!parsed.success) {
        throw new KodaError('core.internal', { detail: `invalid ${name} payload` });
      }
      deps.events.append(tx, {
        name,
        principal,
        payload: deps.redactor.redactValue(parsed.data as Record<string, JsonValue>),
        audit: isAuditEvent(name, principal),
        ...(entity ? { entityKind: entity.kind, entityId: entity.id } : {}),
      });
    },
  };
}

/** The topic every L03 change publishes (L00 §4.6). */
export function vaultTopic(entityId: string | null = null): ChangeEntry {
  return { topic: 'vault', entityId, op: entityId === null ? 'invalidate' : 'upsert' };
}

/**
 * The owner's topic, published with a change of an owned secret's status (L03 §3 "Topics"), so the
 * Providers, Integrations, MCP and Hosts screens refresh.
 */
export function ownerTopic(
  ownerKind: SecretOwnerKind | string | null,
  ownerId: string | null,
): ChangeEntry | null {
  switch (ownerKind) {
    case 'provider':
      return { topic: 'providers', entityId: ownerId, op: 'invalidate' };
    case 'account':
      return { topic: 'integrations', entityId: null, op: 'invalidate' };
    case 'mcp':
      return { topic: 'mcp', entityId: ownerId, op: 'invalidate' };
    case 'host':
      return { topic: 'hosts', entityId: ownerId, op: 'invalidate' };
    case 'automation':
      return { topic: 'automations', entityId: ownerId, op: 'invalidate' };
    default:
      return null;
  }
}

/** Distinct entries (same topic and entity once). */
export function distinctEntries(entries: readonly (ChangeEntry | null)[]): ChangeEntry[] {
  const seen = new Map<string, ChangeEntry>();
  for (const entry of entries) {
    if (entry) seen.set(`${entry.topic}\u0000${entry.entityId ?? ''}`, entry);
  }
  return [...seen.values()];
}
