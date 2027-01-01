import { isDeepStrictEqual } from 'node:util';
import { publishEvent, type WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import type { HostLink } from '../ports';
import type { RegistryDeps } from './deps';
import { entity } from './edit';
import { hostChanged } from './records';

type HostCapabilities = Awaited<ReturnType<RegistryDeps['probe']>>;
type HostSandbox = HostCapabilities['sandbox'];
const DAY = 24 * 3_600_000;

/** What a host can do: at the first connect, when asked, and each day while connected (§5.8). */
export function createProbes(deps: RegistryDeps) {
  const { db, rows, links, clock, logger } = deps;
  /** Of a link, because the next link of a host can lead to another place. */
  const running = new Map<HostLink, Promise<HostCapabilities>>();
  const timers = new Map<string, () => void>();

  async function measure(link: HostLink): Promise<HostCapabilities> {
    const { hostId } = link;
    const facts = await deps.probe(link);
    // It was edited meanwhile, and these are facts of the place before (R5348).
    if (links.current(hostId) !== link) throw new KodaError('host.offline');
    const row = rows.get(hostId);
    const driver = facts.windows?.driver ?? 'posix';
    const before = row.capabilities && (row.capabilities.windows?.driver ?? 'posix');
    db.write((tx) => {
      rows.update(tx, hostId, {
        capabilities: facts,
        platform: facts.platform,
        probed_at: clock.now(),
      });
      if (before !== driver) {
        const { platform } = facts;
        const tier = facts.windows && { windowsTier: driver === 'winsup' ? 1 : 2 };
        const found = { hostId: row.id, platform, driver, ...tier };
        publishEvent(deps, tx, 'host.platform_detected', 'system', found, entity(hostId));
      }
      hostChanged(deps, tx, hostId);
      if (!isDeepStrictEqual(row.capabilities?.sandbox, facts.sandbox)) guardrailsChanged(tx);
    });
    return facts;
  }
  /** The state of the guardrails names the sandbox of each host (L09 §5.10). */
  const guardrailsChanged = (tx: WriteTx) =>
    deps.feed.append(tx, [{ topic: 'guardrails', entityId: null, op: 'invalidate' }]);

  /** Callers at the same time share one. */
  function run(link: HostLink): Promise<HostCapabilities> {
    const { hostId } = link;
    const known = running.get(link);
    if (known) return known;
    const work = measure(link)
      .then((facts) => {
        plan(hostId);
        return facts;
      })
      .finally(() => running.delete(link));
    running.set(link, work);
    return work;
  }

  function stop(id: string): void {
    timers.get(id)?.();
    timers.delete(id);
  }

  function plan(id: string): void {
    stop(id);
    if (!links.current(id)) return;
    const { probed_at: last } = rows.get(id);
    const wait = last === null ? 0 : Math.max(0, last + DAY - clock.now());
    timers.set(
      id,
      clock.setTimer(wait, () => quietly(id)),
    );
  }

  function quietly(id: string): void {
    const link = links.current(id);
    if (!link) return;
    run(link).catch((error: unknown) => {
      // It is tried again tomorrow, or when a person asks.
      logger.warn('host probe failed', { hostId: id, error });
      if (links.current(id) === link)
        timers.set(
          id,
          clock.setTimer(DAY, () => quietly(id)),
        );
    });
  }

  const unlisten = links.onStatus((id, now, before) => {
    if (now.state === before.state) return;
    if (now.state === 'online') plan(id);
    else stop(id);
  });

  return {
    async now(id: string, signal?: AbortSignal): Promise<HostCapabilities> {
      rows.get(id);
      const link = links.current(id) ?? (await links.need(id, signal));
      if (signal?.aborted) throw new KodaError('rpc.cancelled');
      return run(link);
    },
    /** What a command found out about the sandbox of its host. It counts until the next probe. */
    sandbox(id: string, found: Partial<HostSandbox>): void {
      db.write((tx) => {
        const { capabilities } = rows.get(id);
        if (!capabilities) return;
        const sandbox = { ...capabilities.sandbox, ...found };
        if (isDeepStrictEqual(sandbox, capabilities.sandbox)) return;
        rows.update(tx, id, { capabilities: { ...capabilities, sandbox } });
        hostChanged(deps, tx, id);
        guardrailsChanged(tx);
      });
    },
    stop() {
      unlisten();
      for (const id of [...timers.keys()]) stop(id);
    },
  };
}
