import type { BridgeParams, BridgeResult, CoreToMainMethod } from '@koda/contracts/host-bridge';
import { KodaError, type Clock } from '../../kernel';
import type { DesktopHost, DriverEnd } from '../ports';
import { onStream, sameScreen } from './place';
import { openPortal, type PortalTokens } from './portal';
import { checkUinput } from './uinput';
import { connectDriver, type DriverConnection, type DriverPort } from './port';

export interface MainBridge {
  call<M extends CoreToMainMethod>(method: M, params: BridgeParams<M>): Promise<BridgeResult<M>>;
}

/** What main sends without being asked. The entry of the Core feeds it. */
export interface DesktopInbox {
  driverPort(epoch: number, port: DriverPort): void;
  displaysChanged(): void;
}

/** How long the port of a started driver may take. It comes with the answer. */
const PORT_MS = 5_000;
/**
 * Main kills the driver first and tells the stop second (L23 §5.7), so the port closes before the
 * Core knows why. A session that ended meanwhile lost nothing.
 */
export const LOST_GRACE_MS = 1_000;

/** Main's half of desktop use over the bridge of L01 §3.6. */
export function createDesktopHost(deps: {
  clock: Clock;
  /** Rejects with what is missing. Tests replace it. */
  checkUinput?(): Promise<void>;
}): {
  inbox: DesktopInbox;
  /** `tokens`: absent, a portal asks the person each time. */
  host(bridge: MainBridge, tokens?: PortalTokens): DesktopHost;
  close(): void;
} {
  const { clock } = deps;
  const lost = new Set<(how: DriverEnd) => void>();
  const changed = new Set<() => void>();
  const arrivals = new Set<() => void>();
  let current: DriverConnection | undefined;
  let newest = 0;
  let closed = false;
  let grace: (() => void) | undefined;
  /** A driver with a stream, which knows its screen only from the start. */
  let placed: { holds(): Promise<boolean> } | undefined;

  function settleGrace() {
    grace?.();
    grace = undefined;
  }

  function reportLost(how: DriverEnd) {
    placed = undefined;
    settleGrace();
    grace = clock.setTimer(LOST_GRACE_MS, () => {
      grace = undefined;
      for (const listener of [...lost]) listener(how);
    });
  }

  /** The points of a stream were counted for the screens of its start, and no others. */
  async function checkPlace() {
    const before = placed;
    if (!before) return;
    const holds = await before.holds().catch(() => false);
    if (holds || placed !== before) return;
    current?.close();
    current = undefined;
    reportLost('ended');
  }

  const inbox: DesktopInbox = {
    driverPort(epoch, port) {
      if (closed || epoch <= newest) return port.close();
      newest = epoch;
      current?.close();
      current = connectDriver({
        epoch,
        port,
        clock,
        onLost(how) {
          if (current?.epoch === epoch) current = undefined;
          reportLost(how);
        },
      });
      for (const arrived of [...arrivals]) arrived();
    },
    displaysChanged() {
      void checkPlace();
      for (const listener of [...changed]) listener();
    },
  };

  function connection(epoch: number): Promise<DriverConnection> {
    return new Promise((resolve, reject) => {
      const look = () => {
        const found = current?.epoch === epoch ? current : undefined;
        if (!found && newest < epoch) return;
        cancel();
        arrivals.delete(look);
        // A newer one came, or this one is gone again.
        if (found) resolve(found);
        else reject(new KodaError('computer.driver_failed'));
      };
      const cancel = clock.setTimer(PORT_MS, () => {
        arrivals.delete(look);
        reject(new KodaError('computer.driver_failed'));
      });
      arrivals.add(look);
      look();
    });
  }

  return {
    inbox,
    host: (bridge, tokens) => ({
      async call(method, params) {
        // The session is over, so main ends its driver. A driver whose port closes lets go.
        if (method === 'computer.indicator.hide') {
          settleGrace();
          placed = undefined;
          current?.close();
          current = undefined;
        }
        return bridge.call(method, params);
      },
      async driver(backend, display) {
        if (backend === 'uinput') await (deps.checkUinput ?? checkUinput)();
        const { driverEpoch } = await bridge.call('computer.startDriver', {});
        settleGrace();
        const connected = await connection(driverEpoch);
        const screens = async () => (await bridge.call('computer.displays', {})).displays;
        if (backend === 'wayland-portal') {
          const driver = await openPortal(connected, { screens, tokens, display });
          placed = { holds: async () => (await screens()).some((now) => sameScreen(now, display)) };
          return driver;
        }
        const { driver, stream } = await connected.open(backend);
        if (!stream) return driver;
        // `uinput` has one space for all screens, so with two nobody knows where a point is.
        const alone = async () => {
          const [only, ...others] = await screens();
          return others.length === 0 && only !== undefined && sameScreen(only, display);
        };
        if (!(await alone())) throw new KodaError('computer.unsupported');
        placed = { holds: alone };
        return onStream(driver, stream, display);
      },
      onDriverLost(listener) {
        lost.add(listener);
        return () => void lost.delete(listener);
      },
      onDisplaysChanged(listener) {
        changed.add(listener);
        return () => void changed.delete(listener);
      },
    }),
    close() {
      closed = true;
      settleGrace();
      current?.close();
      current = undefined;
    },
  };
}
