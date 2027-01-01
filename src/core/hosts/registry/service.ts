import type { HostServices } from '@koda/contracts/rpc/connection-service';
import type { Principal } from '@koda/contracts/principal';
import { isKodaError } from '../../kernel';
import { wayTo } from '../ssh';
import { configAliases } from './aliases';
import { command, type Caller, type RegistryDeps } from './deps';
import { createEdits } from './edit';
import { createLeaving } from './leave';
import { createProbes } from './probes';
import { createPrompts } from './prompts';
import { DEFAULTS } from './records';
import { LOCAL_HOST, recordOf, type HostRow } from './rows';
import { createHostTest } from './test-run';
import { createTrust } from './trust';
import { detailView, hostView, localView, type LiveHost } from './views';

type Hosts = NonNullable<HostServices['hosts']>;
type Served =
  | 'list'
  | 'get'
  | 'sshConfigAliases'
  | 'create'
  | 'update'
  | 'archive'
  | 'forget'
  | 'test'
  | 'trustKey'
  | 'confirmProxyCommand'
  | 'connect'
  | 'disconnect'
  | 'probe';

/** `hosts.*` of the registry and the links (L24b §3.1). */
export function createHostRegistry(deps: RegistryDeps) {
  const { rows, links, attempts } = deps;
  const edits = createEdits(deps);
  const trust = createTrust(deps);
  const prompts = createPrompts(deps);
  const probes = createProbes(deps);
  const leaving = createLeaving(deps);
  const test = createHostTest(deps);

  function statusOf(row: HostRow): LiveHost['status'] {
    if (row.archived_at !== null && !row.cleanup_pending)
      return { state: 'idle', error: null, via: null };
    const link = links.status(row.id);
    // SSH is there. What does not answer then is the Koda on the host.
    return link.state === 'online' && !link.error
      ? { ...link, error: deps.coreError?.(row.id) ?? null }
      : link;
  }

  const live = (row: HostRow): LiveHost => ({
    status: statusOf(row),
    attempts: row.archived_at !== null ? 0 : links.attempts(row.id),
    activeRuns: deps.work.of(row.id).runs,
    metrics: deps.metrics?.(row.id),
    installs: deps.installs?.(row.id),
    killSwitchOn: deps.killSwitchOn?.(row.id),
  });

  /** Without `principal` it is an answer for somebody who is not at this computer. */
  async function detail(id: string, clientId: string, principal?: Principal) {
    const row = rows.get(id);
    // A file that cannot be read shows in the test. The host is still there.
    const target = await attempts.target(recordOf(row)).catch((error: unknown) => {
      if (isKodaError(error)) return undefined;
      throw error;
    });
    const way = target
      ? await wayTo(recordOf(row), target, {
          get: deps.records.get,
          hop: deps.records.findHop,
          target: attempts.target,
        })
      : [];
    return detailView(rows.get(id), live(rows.get(id)), {
      proxy: target?.proxy,
      shown: links.shown(id),
      way,
      // Files of this computer are for the person in front of it.
      ...(principal === 'local-desktop' ? { filesUnder: deps.home } : {}),
      prompt: prompts.of(id, clientId),
      offered: deps.runtimes?.(rows.get(id)),
    });
  }
  /** Commands answer with the host as it is after them. */
  const answer = async (id: string, { clientId, principal }: Caller) => {
    const value = await detail(id, clientId, principal);
    return { value, changeSeq: deps.feed.head() };
  };

  const listed = ({ includeArchived = false, includeHidden = false } = {}) =>
    rows
      .all()
      .filter(
        (row) => (includeArchived || row.archived_at === null) && (includeHidden || !row.hidden),
      )
      .map((row) =>
        row.kind === 'local' ? localView(row, deps.work.of(row.id).runs) : hostView(row, live(row)),
      );

  const service: Required<Pick<Hosts, Served>> = {
    list: listed,
    get: ({ id }, { clientId, principal }) => detail(id, clientId, principal),
    sshConfigAliases: () => configAliases(deps.home, attempts.context()),
    async create({ host }, caller) {
      return answer(await edits.create(host, caller), caller);
    },
    async update(input, caller) {
      await edits.update(input, caller);
      return answer(input.id, caller);
    },
    async archive({ id }, caller) {
      return { value: await leaving.archive(id, caller), changeSeq: deps.feed.head() };
    },
    async forget({ id }, caller) {
      return { value: await leaving.forget(id, caller), changeSeq: deps.feed.head() };
    },
    async test({ target }, caller) {
      return { value: await test(target, caller), changeSeq: deps.feed.head() };
    },
    async trustKey(input, caller) {
      await trust.key(input, caller);
      return answer(input.id, caller);
    },
    async confirmProxyCommand(input, caller) {
      await trust.command(input, caller);
      return answer(input.id, caller);
    },
    async connect({ id }, caller) {
      rows.get(id);
      const { clientId, signal } = caller;
      await prompts.during(id, clientId, (ask) => links.connect(id, ask, signal));
      deps.asked?.(id);
      return answer(id, caller);
    },
    disconnect({ id }, caller) {
      rows.get(id);
      links.disconnect(id);
      return answer(id, caller);
    },
    async probe({ id }, { signal }) {
      return { value: await probes.now(id, signal), changeSeq: deps.feed.head() };
    },
  };

  return {
    service,
    detail,
    abandoned: leaving.abandoned,
    cleanupError: leaving.cleanupError,
    /** Awaited before anybody else uses a new link. */
    prepare: leaving.settle,
    /**
     * The row of this computer, and what is owed or kept connected since the last start. Safe mode
     * dials nothing by itself (L01 §5.3).
     */
    start({ dial }: { dial: boolean }): void {
      // No client is here yet, so the feed says nothing about it.
      if (!rows.find(LOCAL_HOST))
        command(deps, (tx) => {
          const name = deps.localName.trim().slice(0, 40) || 'localhost';
          rows.insert(tx, LOCAL_HOST, { ...DEFAULTS, name: rows.freeName(name) });
        });
      if (!dial) return;
      leaving.resume();
      for (const row of rows.all())
        if (row.keep_connected && row.archived_at === null)
          void links.need(row.id).catch(() => undefined);
    },
    /** The hosts that the user has in use. */
    all: () => listed(),
    /** Hosts that are online, and all that the user has (L22 §5.7). */
    counts(): { online: number; total: number } {
      const all = rows.all().filter((row) => row.archived_at === null && !row.hidden);
      const up = all.filter(
        (row) => row.kind === 'local' || links.status(row.id).state === 'online',
      );
      return { online: up.length, total: all.length };
    },
    /** What a command found out about the sandbox of its host. */
    sandboxFound: probes.sandbox,
    stop(): void {
      probes.stop();
      leaving.stop();
      links.stop();
    },
  };
}
export type HostRegistry = ReturnType<typeof createHostRegistry>;
