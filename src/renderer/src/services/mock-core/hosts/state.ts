import type { Host } from '@koda/contracts/views/code';
import type {
  ForwardView,
  HostCoreState,
  HostDetailView,
  HostLinkState,
  HostOwedView,
  HostPrompt,
  HostView,
} from '@koda/contracts/views/hosts';
import type { HostJobProgress } from '@koda/contracts/entities/hosts';
import type { KodaErrorCode } from '@koda/contracts/errors';
import type { Journal } from '../connections/stream';
import { fail, fixtureId, type MockKernel } from '../kernel';
import { fingerprint, MAC, SMALL_LINUX, WINDOWS, type Peer } from './peer';

type Settings = Omit<
  HostDetailView,
  keyof HostView | 'prompt' | 'shownKey' | 'keyCheck' | 'jumpHostIds' | 'offeredRuntimes'
>;
/** One host of the mock. What its link does is kept apart from what the user set. */
export interface MockHost extends Settings {
  id: `hst_${string}`;
  name: string;
  kind: 'local' | 'ssh';
  address?: string;
  lastSeenAt?: string;
  archivedAt?: string;
  cleanupPending?: boolean;
  /** Why the removal of Koda stops there, for as long as this is here. */
  cleanupError?: HostOwedView['cleanupError'];
  /** An administrator may have changed how Koda starts there. */
  adminUndo?: string;
  /** The key of the machine that has the Koda of this desktop (L24b §5.23.1). */
  corePlace?: string;
  /** Its own kill switch is on. */
  killSwitchOn?: boolean;
  /** Made from the user's file, because it is on the way to another host. */
  hidden?: boolean;
  /** What `known_hosts` has now, when it is not what the address says. */
  knownHosts?: Peer['inFile'] | null;
  /** Runs that work there now. */
  runs: number;
  /** "Run on its own" is on. */
  autonomyOn: boolean;
  /** Koda starts together with the host. */
  boot?: 'none' | 'requested' | 'installed' | 'failed';
  /** `remote-core`: a Koda of its own works there, and conversations here are copies. */
  mode: NonNullable<HostView['mode']>;
  /** The Koda there (L24b §4.3). */
  core: { state: HostCoreState; version?: string; error?: KodaErrorCode };
  link: {
    state: HostLinkState;
    error?: KodaErrorCode;
    /** The host on the way whose state this is. */
    via?: `hst_${string}`;
    /** The attempt that is on its way. */
    running?: Promise<void>;
    shownKey?: { alg: string; sha256: string };
    prompt?: HostPrompt & { clientId: string; withdraw: () => void };
    /** Rises with each connection, disconnection and edit, so that an old attempt stops. */
    attempt: number;
  };
}

const MINUTE = 60_000;
const DAY = 1_440 * MINUTE;

const INSTALLED: MockHost['core'] = { state: 'installed', version: '0.0.0-mock' };

const blank = (at: string): Settings => ({
  port: 22,
  auth: 'agent',
  secretStored: false,
  transport: 'ssh2',
  concurrency: 2,
  env: [],
  agentForwarding: false,
  keepConnected: false,
  managedRuntimes: [],
  maxOfflineDays: 30,
  orphanDays: 30,
  envelopePct: 20,
  devicePath: false,
  createdAt: at,
  updatedAt: at,
});

/** The hosts of the mock (L24b). `code.listHosts`, the status bar and `hosts.*` all read these. */
export class MockHosts {
  readonly rows = new Map<string, MockHost>();
  readonly forwards = new Map<string, ForwardView>();
  /** The job that works on a host, or on a runtime of it (`<host>/<kind>`), and what each said. */
  readonly jobs = new Map<string, string>();
  readonly jobLogs = new Map<string, Journal<HostJobProgress>>();
  private readonly listeners = new Set<(id: string) => void>();

  constructor(
    readonly kernel: MockKernel,
    demo: boolean,
  ) {
    const at = this.ago(40 * DAY);
    this.add({ ...blank(at), id: 'hst_local', name: 'This Mac', kind: 'local' }, 'idle');
    if (!demo) return;
    const key = (text: string) => ({
      alg: 'ssh-ed25519',
      sha256: fingerprint(text),
      confirmedAt: at,
    });
    this.add(
      {
        ...blank(at),
        id: fixtureId('hst', 'mac-mini'),
        name: 'mac-mini',
        kind: 'ssh',
        mode: 'remote-core',
        address: 'mac-mini.local',
        username: 'dev',
        defaultDir: '/Users/dev/code',
        keepConnected: true,
        concurrency: 4,
        hostKey: key('mac-mini.local'),
        lastSeenAt: this.ago(0),
        capabilities: { ...MAC, probedAt: this.ago(2 * MINUTE) },
      },
      'online',
    );
    this.add(
      {
        ...blank(at),
        id: fixtureId('hst', 'cloud-1'),
        name: 'koda-cloud-1',
        kind: 'ssh',
        address: 'small-1.example.com',
        username: 'dev',
        auth: 'key',
        keyPath: '~/.ssh/id_ed25519',
        hostKey: key('small-1.example.com'),
        lastSeenAt: this.ago(3 * DAY),
        capabilities: { ...SMALL_LINUX, probedAt: this.ago(3 * DAY) },
      },
      'idle',
    );
    const win = this.add(
      {
        ...blank(at),
        id: fixtureId('hst', 'win-build'),
        name: 'win-build',
        kind: 'ssh',
        address: 'win-build.example.com',
        username: 'dev',
        auth: 'password',
        secretStored: true,
        hostKey: key('win-build, before'),
        lastSeenAt: this.ago(9 * DAY),
        capabilities: { ...WINDOWS, probedAt: this.ago(9 * DAY) },
      },
      'blocked',
    );
    win.link.error = 'host.key_mismatch';
    win.link.shownKey = { alg: 'ssh-ed25519', sha256: fingerprint('win-build.example.com') };
  }

  private ago = (ms: number) => new Date(this.kernel.now() - ms).toISOString();

  private add(
    row: Omit<MockHost, 'link' | 'runs' | 'mode' | 'core' | 'autonomyOn'> &
      Partial<Pick<MockHost, 'mode'>>,
    state: HostLinkState,
  ): MockHost {
    const made: MockHost = {
      ...{ mode: 'agentless', autonomyOn: false, ...row, runs: 0 },
      core: row.mode === 'remote-core' ? INSTALLED : { state: 'none' },
      ...(row.mode === 'remote-core' && row.hostKey ? { corePlace: row.hostKey.sha256 } : {}),
      link: { state, attempt: 0 },
    };
    this.rows.set(row.id, made);
    return made;
  }

  create(name: string): MockHost {
    const id = this.kernel.newId('hst');
    return this.add({ ...blank(this.kernel.iso()), id, name, kind: 'ssh' }, 'idle');
  }

  get(id: string): MockHost {
    return this.rows.get(id) ?? fail('host.not_found', id);
  }

  /** A new session or automation may be put there. */
  requireTarget(id: string): MockHost {
    return this.findTarget(id) ?? fail('host.not_found', id);
  }
  findTarget(id: string): MockHost | undefined {
    const row = this.rows.get(id);
    return row?.kind === 'ssh' && !row.archivedAt ? row : undefined;
  }

  changed(id: string): number {
    for (const listener of this.listeners) listener(id);
    this.kernel.change('hosts', id);
    this.kernel.change('status', null, 'invalidate');
    return this.kernel.change(`host:${id}`, id);
  }

  onChanged(listener: (id: string) => void): void {
    this.listeners.add(listener);
  }

  used(): MockHost[] {
    return [...this.rows.values()].filter((row) => !row.archivedAt && !row.hidden);
  }

  /** The same hosts as the screens of Code know them. */
  code(): (Host & Pick<MockHost, 'id'>)[] {
    return this.used().map((row) => ({
      id: row.id,
      name: row.name,
      kind: row.kind,
      status: statusOf(row),
      ...(row.address === undefined ? {} : { address: row.address }),
    }));
  }
}

export function statusOf({ kind, link }: MockHost): Host['status'] {
  if (kind === 'local' || link.state === 'online') return 'online';
  const busy: readonly HostLinkState[] = ['connecting', 'verifying', 'authenticating'];
  return busy.includes(link.state) ? 'connecting' : 'offline';
}
