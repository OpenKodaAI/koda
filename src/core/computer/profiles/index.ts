import type { BrowserProfileView } from '@koda/contracts/entities/computer';
import type { Principal } from '@koda/contracts/principal';
import type { BrowserEngineId, BROWSER_PROFILE_CHANGES } from '@koda/contracts/views';
import type { ChangeFeed, CommandResult, Db, EventStore, WriteTx } from '../../db';
import { KodaError, toIso, type Clock, type IdGenerator } from '../../kernel';
import type { ProfileFolders } from '../browser/profile-folder';
import type { BrowserProfiles } from '../ports';
import { profileRows, type ProfileRow } from './rows';

/**
 * Browser profiles (L23 §5.2): the shared one, one for each agent and those with a name. The row
 * is the profile. Its folder comes and goes with the browser.
 */
export interface Profiles extends BrowserProfiles {
  /** The shared profile of this computer. A migration makes no id, so the Core does it (R4492). */
  ensureShared(): void;
  list(): BrowserProfileView[];
  create(name: string, by: Principal): CommandResult<BrowserProfileView>;
  rename(id: string, name: string, by: Principal): CommandResult<BrowserProfileView>;
  clearData(id: string, by: Principal): Promise<CommandResult<BrowserProfileView>>;
  remove(id: string, by: Principal): Promise<CommandResult<{ ok: true }>>;
  /** After its browser ended. */
  used(profileId: string): Promise<void>;
  /** The agent of an `agent` profile. */
  agentOf(profileId: string): string | null;
}

export interface ProfilesDeps {
  db: Db;
  feed: Pick<ChangeFeed, 'append'>;
  events: Pick<EventStore, 'append'>;
  clock: Clock;
  ids: IdGenerator;
  folders: ProfileFolders;
  /** `permissions.browserProfile` of the agent, as L03 reads a covered row. */
  choice(agentId: string): string;
  engine(): BrowserEngineId;
  browser: {
    contextsOf(profileId: string): number;
    /** Rejects with `browser.profile_in_use`. */
    withProfile<T>(profileId: string, work: () => Promise<T>): Promise<T>;
    /** Ends the browser of the profile, whoever uses it. */
    closeProfile(profileId: string): Promise<void>;
  };
}

type Change = (typeof BROWSER_PROFILE_CHANGES)[number];
const keyOf = (name: string) => name.trim().normalize('NFKC').toLowerCase();
const notFound = () => new KodaError('browser.profile_not_found');

export function createProfiles(deps: ProfilesDeps): Profiles {
  const rows = profileRows(deps.db);

  const view = (row: ProfileRow): BrowserProfileView => ({
    id: row.id as BrowserProfileView['id'],
    kind: row.kind,
    ...(row.name === null ? {} : { name: row.name }),
    ...(row.agent_id === null ? {} : { agentId: row.agent_id as `agt_${string}` }),
    ...(row.host_id === null ? {} : { hostId: row.host_id as `hst_${string}` }),
    engine: row.engine,
    sizeBytes: row.size_bytes,
    ...(row.last_used_at === null ? {} : { lastUsedAt: toIso(row.last_used_at) }),
    // A profile that was never used has no folder yet and nothing is lost (L23 §2.1).
    missing: row.last_used_at !== null && !deps.folders.exists(row.id),
    inUse: deps.browser.contextsOf(row.id) > 0,
  });
  const found = (id: string) => {
    const row = rows.get(id);
    if (!row) throw notFound();
    return row;
  };
  const feed = (tx: WriteTx, id: string, op: 'upsert' | 'delete') =>
    deps.feed.append(tx, [{ topic: 'computer', entityId: id, op }]);

  const record = (tx: WriteTx, id: string, change: Change, by: Principal) =>
    deps.events.append(tx, {
      name: 'browser.profile_changed',
      principal: by,
      payload: { profileId: id, change },
      entityKind: 'browser_profile',
      entityId: id,
    });

  function write(id: string, change: Change, by: Principal, apply: (tx: WriteTx) => void) {
    return deps.db.write((tx) => {
      apply(tx);
      record(tx, id, change, by);
      return feed(tx, id, change === 'deleted' ? 'delete' : 'upsert');
    });
  }
  const free = (key: string, except?: string) => {
    const other = rows.byName(key);
    if (other && other.id !== except) throw new KodaError('browser.profile_name_taken');
  };
  const insert = (tx: WriteTx, id: string, row: Pick<ProfileRow, 'kind'> & Partial<ProfileRow>) =>
    rows.insert(tx, { engine: deps.engine(), created_at: deps.clock.now(), ...row, id });
  const add = (row: Pick<ProfileRow, 'kind'> & Partial<ProfileRow>, by: Principal) => {
    const id = deps.ids.next('bpr');
    return { id, changeSeq: write(id, 'created', by, (tx) => insert(tx, id, row)) };
  };
  const result = (id: string, changeSeq: number) => ({ value: view(found(id)), changeSeq });

  async function erase(id: string, by: Principal) {
    await deps.folders.remove(id);
    return write(id, 'deleted', by, (tx) => rows.remove(tx, id));
  }

  function ensureShared() {
    if (rows.shared()) return;
    const id = deps.ids.next('bpr');
    // At boot nobody listens yet, so the feed of changes starts without it.
    deps.db.write((tx) => {
      insert(tx, id, { kind: 'shared' });
      record(tx, id, 'created', 'system');
    });
  }

  return {
    ensureShared,
    list: () => rows.list().map(view),
    exists: (id) => rows.get(id) !== undefined,
    agentOf: (id) => rows.get(id)?.agent_id ?? null,
    forAgent(agentId, hostId) {
      // The profiles of a host are in the database of its Core, so none is found here (R5041).
      if (hostId !== null) return Promise.reject(new KodaError('computer.unsupported'));
      const choice = deps.choice(agentId);
      // The Core of a host has no profile before the first use of its browser (L23 AC 38).
      if (choice === 'shared') ensureShared();
      const shared = choice === 'shared' ? rows.shared() : undefined;
      // A named profile that is gone, or that belongs to another agent, is not used.
      const named = rows.get(choice);
      const picked = shared ?? (named?.kind === 'named' ? named : undefined);
      const own = picked ?? rows.ofAgent(agentId).find(({ host_id }) => host_id === null);
      const id = own?.id ?? add({ kind: 'agent', agent_id: agentId }, 'system').id;
      return Promise.resolve({ id, dir: deps.folders.path(id) });
    },
    create(name, by) {
      const key = keyOf(name);
      free(key);
      const made = add({ kind: 'named', name: name.trim(), name_key: key }, by);
      return result(made.id, made.changeSeq);
    },
    rename(id, name, by) {
      if (found(id).kind !== 'named') throw new KodaError('browser.profile_builtin');
      const key = keyOf(name);
      free(key, id);
      const seq = write(id, 'renamed', by, (tx) => rows.rename(tx, id, name.trim(), key));
      return result(id, seq);
    },
    async clearData(id, by) {
      found(id);
      const seq = await deps.browser.withProfile(id, async () => {
        found(id);
        await deps.folders.remove(id);
        return write(id, 'cleared', by, (tx) => rows.cleared(tx, id));
      });
      return result(id, seq);
    },
    async remove(id, by) {
      if (found(id).kind !== 'named') throw new KodaError('browser.profile_builtin');
      const changeSeq = await deps.browser.withProfile(id, () => {
        found(id);
        return erase(id, by);
      });
      return { value: { ok: true }, changeSeq };
    },
    async used(id) {
      const size = await deps.folders.sizeOf(id);
      deps.db.write((tx) => {
        if (rows.used(tx, id, deps.clock.now(), size, deps.engine()) > 0) feed(tx, id, 'upsert');
      });
    },
    async removeOfAgent(agentId) {
      for (const { id } of rows.ofAgent(agentId)) {
        await deps.browser.closeProfile(id);
        await deps.browser.withProfile(id, () => erase(id, 'system'));
      }
    },
  };
}
