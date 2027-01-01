import type { SessionService } from '../../computer';
import {
  createDisplayLook,
  createHostScreen,
  createHostVault,
  type FillStore,
  type SessionControls,
  type TakenView,
} from '../../host-side/computer';
import type { HostHome } from '../../host-side/home';
import type { SecretRedactor } from '../../secrets';
import type { AnyToolSpec } from '../../tools';
import { late } from './late';
import type { Kernel } from './types';

/** The computer of this host for the runs of its desktop (L23 §5.11). A desktop has none of this. */

const FILL = 'browser_fill_secret';

export function hostComputer(
  k: Pick<Kernel, 'clock' | 'ports'>,
  parts: { fills: FillStore; home: Pick<HostHome, 'fill'>; redactor: SecretRedactor },
) {
  const sessions = late<Pick<SessionService, 'onApproval'>>('sessions of a host');
  const vault = createHostVault({
    ...parts,
    // The session shows that a person has to answer, as it does for a question of this Core.
    asked: (runId, callId, news) => sessions.get().onApproval(runId, callId, news),
  });

  const look = createDisplayLook({
    clock: k.clock,
    environments: k.ports.environments ?? (() => []),
  });

  let arrived = () => Promise.resolve(false);

  return {
    vault,
    look,
    /** Whether what went to the desktop is there, once somebody holds the link. */
    sentBy(sent: () => Promise<boolean>) {
      arrived = sent;
    },
    /** The browser here in the hands of the person at the desktop (L23 §5.8). */
    screen: (view: TakenView, made: SessionControls) =>
      createHostScreen({ view, sessions: made, arrived: () => arrived() }),
    /** Where a window of the browser opens: null without a session of X11. */
    window() {
      const screen = look();
      if (!screen?.display) return null;
      const { display: DISPLAY, xAuthority } = screen;
      return { DISPLAY, ...(xAuthority ? { XAUTHORITY: xAuthority } : {}) };
    },
    connect: (made: Pick<SessionService, 'onApproval'>) => sessions.set(made),
    /** The desktop decides about a fill and asks its person (R79). This host asks nobody. */
    tool(spec: AnyToolSpec): AnyToolSpec {
      const { operation } = spec;
      if (spec.name !== FILL || !operation) return spec;
      return {
        ...spec,
        classes: ['read'],
        listedClasses: ['read'],
        homeCall: true,
        async operation(input, ctx) {
          const made = await operation(input, ctx);
          const { computer: _asks, ...facts } = made.facts ?? {};
          return { ...made, declared: ['read'], facts };
        },
      };
    },
  };
}
export type HostComputer = ReturnType<typeof hostComputer>;
