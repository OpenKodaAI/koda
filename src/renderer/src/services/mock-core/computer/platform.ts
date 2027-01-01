import type { ComputerSessionView, ComputerStatus } from '@koda/contracts/entities/computer';
import type { MockState } from '../state';

type Desktop = ComputerStatus['desktop'];

const INSTALL_STEP_MS = 400;

/** What the computer of the demo lets Koda do: its permissions and its browser (L23 §4.1, §5.6). */
export class MockPlatform {
  private permissions: Desktop['permissions'] = {
    screen: 'granted',
    accessibility: 'not-determined',
  };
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
