import type { SandboxStatus } from '@koda/contracts/entities/guardrails';
import { createIdGenerator, KodaError, realClock, type Clock } from '../../kernel';
import type { HostDriver } from '../../hosts';
import type { ScopeGuard } from '../ports';
import type { HostProcessEnv, HostProcessRow } from './process-env';
import { createSshWorkspace } from './ssh-workspace';

/** The workspace of one host for tests, with its rows and its log in memory. */
export function hostWorkspace(
  first: HostDriver,
  guard: ScopeGuard,
  options: {
    clock?: Clock;
    /** The connection after a lost one. Without it nobody reaches the host again. */
    next?: HostProcessEnv['next'];
    variables?: Record<string, string>;
    watch?: 'native' | 'polling';
    pollMs?: number;
    sandbox?: SandboxStatus;
  } = {},
) {
  const { clock = realClock } = options;
  const ids = createIdGenerator(clock);
  let driver = first;
  const rows = new Map<string, HostProcessRow & { state: 'open' | 'left' | number | null }>();
  const audited: Parameters<NonNullable<HostProcessEnv['audit']>>[0][] = [];
  const remains: string[] = [];
  const set = (id: string, state: 'left' | number | null) => {
    const row = rows.get(id);
    if (row) row.state = state;
  };
  const processes: HostProcessEnv = {
    clock,
    driver: () => Promise.resolve(driver),
    async next(lost, signal) {
      if (!options.next) throw new KodaError('host.offline');
      driver = await options.next(lost, signal);
      return driver;
    },
    whenUp: () => Promise.resolve(driver),
    variables: () => Promise.resolve(options.variables ?? {}),
    rows: {
      newId: () => ids.next('prc'),
      expected: () => undefined,
      started: (row) => rows.set(row.id, { ...row, state: 'open' }),
      ended: set,
      left: (id) => set(id, 'left'),
    },
    remains: (path) => remains.push(path),
    audit: (entry) => audited.push(entry),
  };
  let names = 0;
  const ws = createSshWorkspace({
    hostId: first.hostId,
    guard,
    token: () => (names += 1).toString(16).padStart(8, '0'),
    processes,
    facts: () => ({
      watch: options.watch ?? 'polling',
      darwin: first.os === 'darwin',
      windows: first.os === 'windows',
    }),
    sandbox: options.sandbox ?? 'unsandboxed',
    pollMs: () => options.pollMs ?? 200,
    forward: () => Promise.reject(new KodaError('host.forward_limit')),
  });
  return { ws, rows, audited, remains, processes };
}
