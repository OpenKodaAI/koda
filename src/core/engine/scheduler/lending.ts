import type { WriteTx } from '../../db';

/**
 * Slot lending (L06 §5.4, L19 §5.3). A run that waits for a worker it delegated to does nothing,
 * so the two share one slot: in each limit a run counts only while none of the workers below it
 * holds a slot. Nothing is stored, so a slot is back the moment the worker stops holding it, also
 * after a crash.
 */

interface Link {
  run_id: string;
  caller: string | null;
  caller_agent: string | null;
  caller_connection: string | null;
  caller_host: string | null;
  origin: 'channel_assign' | 'delegate';
  detached: number;
  conversation_id: string;
  state: string;
}

export interface Holder {
  id: string;
  agent_id: string;
  provider_connection_id: string;
  host_id: string | null;
}

/** One limit: what is in use per key, with callers left out while something below them holds. */
export class SlotUse {
  private readonly held = new Set<string>();
  private readonly covered = new Set<string>();
  private readonly used = new Map<string, number>();

  /** Slots the run would add: none when a caller above it, or a worker below it, has one. */
  private added(id: string, callers: readonly string[]): number {
    const own = this.covered.has(id) || this.held.has(id) ? 0 : 1;
    return own - callers.filter((c) => this.held.has(c) && !this.covered.has(c)).length;
  }

  full(id: string, key: string, limit: number, callers: readonly string[]): boolean {
    return this.added(id, callers) > 0 && (this.used.get(key) ?? 0) >= limit;
  }

  take(id: string, key: string, callers: readonly string[]): void {
    this.used.set(key, (this.used.get(key) ?? 0) + this.added(id, callers));
    this.held.add(id);
    for (const caller of callers) this.covered.add(caller);
  }

  count(key: string): number {
    return this.used.get(key) ?? 0;
  }
}

export class Lending {
  private readonly links: ReadonlyMap<string, Link>;

  constructor(tx: Pick<WriteTx, 'conn'>) {
    const rows = tx.conn
      .prepare(
        `select w.run_id, w.parent_run_id as caller, p.agent_id as caller_agent,
                p.provider_connection_id as caller_connection, p.host_id as caller_host, w.origin, w.detached,
                w.conversation_id, w.state
           from workers w join runs r on r.id = w.run_id left join runs p on p.id = w.parent_run_id
          where w.state in ('queued', 'running', 'waiting', 'stopped') and w.origin <> 'mention'
          order by r.rowid`,
      )
      .all() as Link[];
    this.links = new Map(rows.map((row) => [row.run_id, row]));
  }

  /** The runs that wait on this one, nearest first, narrowed to those `same` accepts. */
  private waiting(id: string, same: (link: Link) => boolean): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    let link = this.links.get(id);
    while (link?.caller && link.origin === 'delegate' && link.detached === 0) {
      if (seen.has(link.caller)) break;
      seen.add(link.caller);
      if (same(link)) out.push(link.caller);
      link = this.links.get(link.caller);
    }
    return out;
  }

  callers(id: string): string[] {
    return this.waiting(id, () => true);
  }
  callersOfAgent(row: Holder): string[] {
    return this.waiting(row.id, (link) => link.caller_agent === row.agent_id);
  }
  callersOnConnection(row: Holder): string[] {
    return this.waiting(row.id, (link) => link.caller_connection === row.provider_connection_id);
  }
  callersOnHost(row: Holder): string[] {
    return this.waiting(row.id, (link) => link.caller_host === row.host_id);
  }
  /** Only callers that are workers count in the limit of a conversation. */
  callersAtWork(id: string): string[] {
    return this.waiting(id, (link) => link.caller !== null && this.links.has(link.caller));
  }

  /** The conversation whose limit a worker counts in: that of the first worker of its branch. */
  conversationOf(id: string): string | undefined {
    let link = this.links.get(id);
    for (let depth = 0; link?.caller && depth < 8; depth += 1) {
      const above = this.links.get(link.caller);
      if (!above) break;
      link = above;
    }
    return link?.conversation_id;
  }

  /** The workers at work, for `channels.activePerConversation`. */
  active(): string[] {
    return [...this.links.values()]
      .filter((link) => link.state === 'running' || link.state === 'waiting')
      .map((link) => link.run_id);
  }
}
