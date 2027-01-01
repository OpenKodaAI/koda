import type { Principal } from '@koda/contracts/principal';
import type { HostKillSwitch, HostlinkServices, HostRunStates, HostVaultState } from './ports';
import type { LinkState } from './state';

/** `hostlink.hello`, `hostlink.killSwitch` and `hostlink.shutdown` (L24b §3.2, §5.26). */
export function linkServices(deps: {
  state: LinkState;
  killSwitch: HostKillSwitch;
  runs: Pick<HostRunStates, 'active'>;
  /** Who a call of the desktop acts as here. */
  desktop: Principal;
  schemaVersion: string;
  dataDirId: string;
  changeSeqHead(): number;
  offlinePaused(): string[];
  vault(): HostVaultState;
  /** This answer carries what the vault had to say. */
  vaultTold?(): void;
  /** Ends this Core, after its runs were interrupted or at once. */
  exit(drain: boolean): void;
}): Required<Pick<HostlinkServices, 'hello' | 'killSwitch' | 'shutdown'>> {
  const { state, killSwitch } = deps;
  return {
    hello({ contractVersion: _theirs, desktopVersion: _desktop, ...settings }) {
      state.settings(settings);
      const vault = deps.vault();
      deps.vaultTold?.();
      const here = killSwitch.here();
      return {
        changeSeqHead: deps.changeSeqHead(),
        schemaVersion: deps.schemaVersion,
        dataDirId: deps.dataDirId,
        killSwitch: killSwitch.engaged(),
        ...(here === undefined ? {} : { killSwitchHere: here }),
        offlinePausedRunIds: deps.offlinePaused().slice(0, 1_000),
        vault,
        quiesced: state.quiesced(),
      };
    },
    async killSwitch({ engaged, seen }) {
      // The switch pauses all of them in one step, so what was active before it is what it paused.
      const active = engaged && !killSwitch.engaged() ? deps.runs.active() : [];
      await killSwitch.set(engaged, deps.desktop, seen);
      return { ok: true, pausedRunIds: active.slice(0, 1_000) };
    },
    shutdown({ drain }) {
      deps.exit(drain);
      return { ok: true };
    },
  };
}
