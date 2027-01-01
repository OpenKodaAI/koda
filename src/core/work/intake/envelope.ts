import { toIso } from '../../kernel';
import type { EventActor, FieldValue, VendorEvent } from './ports';

/** What an event is stored as: the envelope in its blob and the values in its row (L18 §5.7.4). */

const RAW_MAX = 1024 * 1024;
const LINE_MAX = 500;
const FIELD_MAX = 200;
const FIELDS_MAX = 40;

export interface Envelope {
  source: string;
  event: string;
  accountId: string;
  occurredAt: string;
  actor: EventActor | null;
  resource: { kind: string; id: string; key?: string; url?: string };
  thread: string | null;
  title?: string;
  url?: string;
  fields: VendorEvent['fields'];
  createdByKoda: boolean;
  raw: unknown;
}

const line = (text: string, max = LINE_MAX) => [...text].slice(0, max).join('');

/** A vendor object that is too large keeps its beginning, as text and marked. */
function bounded(raw: unknown): unknown {
  const json = JSON.stringify(raw) ?? 'null';
  const size = Buffer.byteLength(json);
  if (size <= RAW_MAX) return raw ?? null;
  return { truncated: true, bytes: size, json: json.slice(0, RAW_MAX / 4) };
}

export function envelopeOf(
  event: VendorEvent,
  context: {
    source: string;
    accountId: string;
    name: string;
    observedAt: number;
    createdByKoda: boolean;
  },
): Envelope {
  const { title, url, actor } = event;
  return {
    source: context.source,
    event: context.name,
    accountId: context.accountId,
    occurredAt: toIso(event.occurredAt ?? context.observedAt),
    actor: actor && {
      id: actor.id,
      ...(actor.name === undefined ? {} : { name: line(actor.name) }),
    },
    resource: event.item,
    thread: event.thread,
    ...(title === undefined ? {} : { title: line(title) }),
    ...(url === undefined ? {} : { url }),
    fields: event.fields,
    createdByKoda: context.createdByKoda,
    raw: bounded(event.raw),
  };
}

/** A row takes single short values only. Lists and long text stay in the blob. */
export function rowFields(fields: VendorEvent['fields']): Record<string, FieldValue> {
  const values = Object.entries(fields).flatMap(([name, value]): [string, FieldValue][] => {
    if (value === null || typeof value === 'number' || typeof value === 'boolean')
      return [[name, value]];
    return typeof value === 'string' ? [[name, line(value, FIELD_MAX)]] : [];
  });
  return Object.fromEntries(values.slice(0, FIELDS_MAX));
}
