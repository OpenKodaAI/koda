import { inBackground, KodaError, type Logger } from '../../kernel';
import type { LinkStatus } from '../ports';
import type { HostRecord } from '../record';
import {
  newEntry,
  shortStatus,
  statusOf,
  WAITS,
  type Entry,
  type LinkNote,
  type LinkPatch,
  type LinkRecords,
} from './entry';
import { BLOCK_OF, nextState, type LinkEvent } from './link-state';

/** The state of every link, and the one place that changes it (L24b §4.1). */

type StatusListener = (hostId: string, now: LinkStatus, before: LinkStatus) => void;

export interface LinkBook {
  record(id: string): HostRecord;
  entry(id: string): Entry;
  find(id: string): Entry | undefined;
  all(): Entry[];
  remove(id: string): void;
  change(
    entry: Entry,
    to: Partial<Pick<Entry, 'state' | 'error' | 'via' | 'attempts'>>,
    patch?: LinkPatch,
    notes?: readonly LinkNote[],
  ): void;
  /** What the table of §4.1 leaves out changes nothing. */
  step(entry: Entry, event: LinkEvent, to?: Partial<Entry>, notes?: readonly LinkNote[]): void;
  listen(listener: StatusListener): () => void;
}

export function createBook(
  records: LinkRecords,
  /** A host behind a jump host stopped waiting, because the jump host did. */
  onRelease: (entry: Entry) => void,
  logger?: Pick<Logger, 'warn'>,
): LinkBook {
  const entries = new Map<string, Entry>();
  const listeners = new Set<StatusListener>();

  function record(id: string): HostRecord {
    const host = records.get(id);
    // An archived host is only reached for the cleanup that it owes (L24b §5.23).
    if (!host || (host.archivedAt !== null && !host.cleanupPending))
      throw new KodaError('host.not_found');
    return host;
  }

  const change: LinkBook['change'] = (entry, to, patch = {}, notes = []) => {
    const before = statusOf(entry);
    const from = shortStatus(entry);
    Object.assign(entry, to);
    const status = shortStatus(entry);
    const all: LinkPatch = { ...patch };
    // The block of a jump host is written in the row of that host only.
    const block = entry.via === null ? (BLOCK_OF[entry.state] ?? null) : null;
    if (block !== (records.get(entry.id)?.linkBlock ?? null)) all.linkBlock = block;
    if (entry.error !== before.error) all.lastError = entry.error;
    const told: LinkNote[] = [...notes];
    if (from !== status) told.push({ type: 'host.status_changed', from, to: status });
    if (Object.keys(all).length > 0 || told.length > 0) records.save(entry.id, all, told);
    if (entry.state === before.state && entry.error === before.error && entry.via === before.via)
      return;
    for (const listener of [...listeners])
      inBackground(logger, 'the state of a link', () =>
        listener(entry.id, statusOf(entry), before),
      );
    if (WAITS.has(before.state) && !WAITS.has(entry.state)) release(entry.id);
  };

  function release(jump: string): void {
    for (const entry of [...entries.values()]) {
      if (entry.via !== jump || !WAITS.has(entry.state)) continue;
      change(entry, { state: 'idle', via: null, error: null });
      onRelease(entry);
    }
  }

  return {
    record,
    entry(id) {
      const known = entries.get(id);
      if (known) return known;
      const entry = newEntry(record(id));
      entries.set(id, entry);
      return entry;
    },
    find: (id) => entries.get(id),
    all: () => [...entries.values()],
    remove: (id) => void entries.delete(id),
    change,
    step(entry, event, to = {}, notes = []) {
      const state = nextState(entry.state, event);
      if (state !== undefined) change(entry, { ...to, state }, {}, notes);
    },
    listen(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
