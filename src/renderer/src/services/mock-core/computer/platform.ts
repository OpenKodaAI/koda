import type { ComputerSessionView, ComputerStatus } from '@koda/contracts/entities/computer';
import type { OsPermissionItem } from '@koda/contracts/permissions-bridge';
import type { OsPermission, OsPermissionOutcome } from '@koda/contracts/views/permissions';
import type { MockState } from '../state';

type Desktop = ComputerStatus['desktop'];

const INSTALL_STEP_MS = 400;

/** What the computer of the demo lets Koda do: its permissions and its browser (L23 §4.1, §5.6). */
export class MockPlatform {
  private permissions: Desktop['permissions'] = {
    screen: 'granted',
    accessibility: 'not-determined',
  };
  /** What the demo stands for is a Mac that Koda is new on. */
  private others: OsPermissionItem[] = [
    { kind: 'microphone', state: 'not-determined' },
    { kind: 'notifications', state: 'unknown' },
    { kind: 'files', state: 'unknown' },
    { kind: 'localNetwork', state: 'unknown' },
    { kind: 'loginItem', state: 'off' },
  ];
  private installing: { pct: number; timer: unknown } | undefined;
  /** What the web demo stands for. A test shows another system. */
  support: Desktop['platformSupport'] = 'native';
  needsRelaunch = false;

  constructor(
    private readonly state: MockState,
    private installed: boolean,
  ) {}

  status(live: ComputerSessionView[]): ComputerStatus {
    const setting = (key: string) => this.state.setting(key);
    return {
      browser: {
        enabled: setting('computer.browser.enabled') as boolean,
        engine: setting('computer.browser.engine') as ComputerStatus['browser']['engine'],
        engineInstalled: this.installed,
        installable: true,
        ...(this.installing ? { installing: { pct: this.installing.pct } } : {}),
        channels: ['chrome'],
      },
      desktop: {
        enabled: setting('computer.desktop.enabled') as boolean,
        experimental: true,
        platformSupport: this.support,
        permissions: this.permissions,
        hotkeyRegistered: live.some(({ kind }) => kind === 'desktop'),
        needsRelaunch: this.needsRelaunch,
      },
      live: live.slice(0, 64),
    };
  }

  permit(
    kind: keyof Desktop['permissions'],
    state: Desktop['permissions']['screen'] = 'granted',
  ): void {
    this.permissions = { ...this.permissions, [kind]: state };
    this.state.kernel.change('computer', null);
  }

  /** Only a Mac has them all. Another system of a test has none (L26 §5.14). */
  systemPermissions(): OsPermissionItem[] {
    if (this.support !== 'native') return [];
    const [microphone, ...rest] = this.others;
    const flags = (['screen', 'accessibility'] as const).flatMap((kind): OsPermissionItem[] => {
      const state = this.permissions[kind];
      return state === 'unsupported' ? [] : [{ kind, state }];
    });
    return [...(microphone ? [microphone] : []), ...flags, ...rest];
  }

  setPermission(kind: OsPermission, state: OsPermissionItem['state']): void {
    this.others = this.others.map((item) => (item.kind === kind ? { kind, state } : item));
    this.state.kernel.change('app', null);
  }

  /** The person of the demo says yes to everything that can be asked. */
  ask(kind: OsPermission): OsPermissionOutcome {
    const state = this.systemPermissions().find((item) => item.kind === kind)?.state;
    if (state === undefined || state === 'off' || state === 'restricted') return 'unavailable';
    if (state === 'granted') return 'granted';
    if (kind === 'screen' || kind === 'accessibility') {
      this.permit(kind);
      this.state.kernel.change('app', null);
      return 'guided';
    }
    if (kind !== 'localNetwork') this.setPermission(kind, 'granted');
    return state === 'denied' ? 'guided' : 'asked';
  }

  install(): void {
    if (this.installed || this.installing) return;
    const step = (pct: number) => {
      if (pct >= 100) {
        this.installing = undefined;
        this.installed = true;
      } else {
        const next = () => step(pct + 25);
        const timer = this.state.kernel.timers.setTimeout(next, INSTALL_STEP_MS);
        this.installing = { pct, timer };
      }
      this.state.kernel.change('computer', null);
    };
    step(0);
  }

  dispose(): void {
    if (this.installing) this.state.kernel.timers.clearTimeout(this.installing.timer);
    this.installing = undefined;
  }
}
