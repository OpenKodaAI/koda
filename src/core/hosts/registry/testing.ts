import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createEventStore, createKernelMeta, type ChangeFeed, type Db } from '../../db';
import {
  createDomainBus,
  KodaError,
  type FakeClock,
  type IdGenerator,
  type Logger,
} from '../../kernel';
import type { ProcessSpawner, SpawnedProcess } from '../../processes';
import { createSecrets } from '../../secrets';
import type { localClient } from '../../../../test/fixtures/local-client';
import { makeSshKey, type FakeSsh } from '../../../../test/fake-ssh';
import { createAttempts, createConnections, systemDialer, type Dialer } from '../ssh';
import type { HostLink } from '../ports';
import { probeHost } from '../probe';
import type { RegistryDeps } from './deps';
import { createLinkRecords, DEFAULTS } from './records';
import { createHostRows, type HostSettings } from './rows';
import { createHostRegistry, type HostRegistry } from './service';

/** Hosts of a real database, reached over real sockets, with a home folder of their own. */

export interface HostRigDeps {
  db: Db;
  feed: ChangeFeed;
  clock: FakeClock;
  ids: IdGenerator;
  logger: Logger;
  /** A temporary folder. */
  dir: string;
}

export function hostRig(
  t: HostRigDeps,
  /** The OpenSSH client of this computer, for hosts that are set to it. */
  local?: Pick<ReturnType<typeof localClient>, 'client'>,
) {
  const home = join(t.dir, 'home');
  mkdirSync(join(home, '.ssh'), { recursive: true, mode: 0o700 });
  const file = (name: string, text: string) => {
    const path = join(home, '.ssh', name);
    writeFileSync(path, text, { mode: 0o600 });
    return path;
  };
  /** The key that opens every account `ada` of these tests. */
  const pair = makeSshKey();
  const keyPath = file('test_key', pair.privateKey);

  const events = createEventStore(t);
  const domainBus = createDomainBus();
  let count = 0;
  const random = (size: number) => Uint8Array.from({ length: size }, () => (count += 7) % 256);
  const rows = createHostRows({ ...t, random });
  const records = createLinkRecords({ ...t, events, domainBus, rows });

  const dials: { host: string; port: number; at: number }[] = [];
  const dialer: Dialer = {
    ...systemDialer,
    connect(to, signal) {
      dials.push({ ...to, at: t.clock.now() });
      return systemDialer.connect(to, signal);
    },
  };
  const spawned: Parameters<ProcessSpawner['spawn']>[0][] = [];
  const env: Record<string, string> = {};
  const state = {
    env,
    secrets: new Map<string, string>(),
    /** What a started command is connected to. */
    child: undefined as (() => SpawnedProcess) | undefined,
    random: () => 0.5,
    registry: undefined as HostRegistry | undefined,
    /** What comes after the registry on a new link. */
    prepare: undefined as ((link: HostLink, signal: AbortSignal) => Promise<void>) | undefined,
    vault: undefined as ((ref: string) => string) | undefined,
  };
  const attempts = createAttempts({
    clock: t.clock,
    home,
    localUser: 'ada',
    env: () => env,
    platform: 'linux',
    dialer,
    ...(local ? { system: { terminal: local.client.terminal, tmp: t.dir } } : {}),
    proxy: local?.client ?? {
      spawner: {
        spawn(options) {
          spawned.push(options);
          if (!state.child) throw new Error('no child in this test');
          return Promise.resolve(state.child());
        },
      },
      env: () => env,
      cwd: home,
      platform: 'linux',
    },
    secret(ref) {
      const value = state.secrets.get(ref) ?? state.vault?.(ref);
      if (value === undefined) throw new Error(`no secret ${ref}`);
      return value;
    },
  });
  const make = () =>
    createConnections({
      clock: t.clock,
      random: () => state.random(),
      attempts,
      records,
      async prepare(link, signal) {
        await state.registry?.prepare(link, signal);
        await state.prepare?.(link, signal);
      },
    });
  let links = make();

  return {
    home,
    file,
    pair,
    keyPath,
    rows,
    records,
    attempts,
    dials,
    spawned,
    state,
    random,
    events,
    domainBus,
    get links() {
      return links;
    },
    /** The service over the same rows, with a real vault. */
    async registry(more: Partial<RegistryDeps> = {}) {
      const secrets = createSecrets({
        ...t,
        events,
        meta: createKernelMeta(t),
        platform: 'linux',
        dataDir: t.dir,
        homeDir: () => Promise.resolve(home),
        keyWrapper: undefined,
        bridge: { call: () => Promise.reject(new KodaError('core.no_host')) },
        scryptCost: { N: 1024, r: 8, p: 1 },
      });
      const passphrase = 'correct horse battery';
      await secrets.api.vaultSetup({ method: 'passphrase', passphrase }, 'local-desktop');
      state.vault = (ref) => secrets.store.resolve(ref);
      const registry = createHostRegistry({
        ...t,
        events,
        domainBus,
        rows,
        records,
        attempts,
        links,
        random,
        secrets: secrets.store,
        questions: secrets.questions,
        work: { of: () => ({ runs: 0, own: 0, worktrees: 0 }) },
        probe: (link: HostLink, signal) => probeHost(link, t.clock, { signal }),
        remove: () => Promise.resolve(),
        modes: ['agentless'],
        home,
        localName: 'desk',
        ...more,
      });
      state.registry = registry;
      return { ...registry, secrets };
    },
    /** What the next start of the Core sees: the rows and nothing else. */
    restart() {
      links.stop();
      links = make();
      return links;
    },
    /** The account that `ada` has on a fake host. */
    users: { ada: { keys: [pair.publicKey] } },
    add(name: string, values: Partial<HostSettings> & { hidden?: boolean } = {}) {
      const id = t.ids.next('hst');
      const login = { auth: 'key', key_path: keyPath, username: 'ada' } as const;
      t.db.write((tx) => rows.insert(tx, id, { ...DEFAULTS, ...login, name, ...values }));
      return id;
    },
    /** A person said yes to the key of this server. */
    trust(id: string, { hostKey }: Pick<FakeSsh, 'hostKey'>) {
      records.save(id, { hostKey: { alg: 'ssh-ed25519', sha256: hostKey.fingerprint } }, []);
    },
    told: (type?: string) =>
      (
        t.db.conn.prepare('select name type, payload from events order by seq').all() as {
          type: string;
          payload: string;
        }[]
      )
        .map((row) => ({ type: row.type, ...(JSON.parse(row.payload) as { hostId?: string }) }))
        .filter((event) => type === undefined || event.type === type),
  };
}
export type HostRig = ReturnType<typeof hostRig>;
