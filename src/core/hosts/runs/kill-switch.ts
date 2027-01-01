import type { CoreSession, HostHello } from '../link/ports';
import type { createBackground } from './link';
import type { HostRunsDeps } from './ports';

/**
 * The kill switch of this desktop on its hosts (L24b §5.26). A host without a link is owed the
 * state, and hears of it before anything else. A link that is frozen has no kill switch: there
 * every run of the namespace is stopped.
 *
 * A host has a switch of its own as well: a paired device can engage it there (§5.18.1), and only
 * a person at this desktop releases it (R5430). What a host says of itself is never a reason to
 * release it. The host counts how often that was, and each release names the time that the person
 * knew of, so one that arrives late lifts nothing that came after it (R5616).
 */
export function createHostKillSwitch(
  { db, cores, sync, logger, killEngaged, hostChanged, halted }: HostRunsDeps,
  background: ReturnType<typeof createBackground>,
  /** The switch of the host itself is another one now. */
  moved: (hostId: string) => void,
) {
  const hosts = db.conn.prepare("select id from hosts where mode = 'remote-core'").pluck();
  const turns = new Map<string, Promise<void>>();
  /** Hosts that said that their own switch is on. The next link says it again. */
  const own = new Set<string>();
  /** Which time that was, as the host said it last. */
  const here = new Map<string, number>();
  /** Released, and the host has not said so in its stream yet: what is on its way there is old. */
  const releasing = new Set<string>();
  /** This desktop engages it right now. The stream of the host can say so before the answer does. */
  const engaging = new Set<string>();

  function setOwn(hostId: string, on: boolean): void {
    if (own.has(hostId) === on) return;
    if (on) own.add(hostId);
    else own.delete(hostId);
    if (on) db.write((tx) => halted?.(tx, hostId));
    hostChanged(hostId);
    moved(hostId);
  }
  /** This desktop engaged it there. */
  const isOurs = (hostId: string) =>
    engaging.has(hostId) || sync.get(hostId).kill_switch_sent === 'engaged';
  /** Whether a host that says `on` means its own switch. */
  function isItsOwn(hostId: string, on: boolean, time: number | undefined): boolean {
    if (time === undefined) here.delete(hostId);
    else here.set(hostId, time);
    if (!on) return false;
    return time === undefined ? !isOurs(hostId) : time > sync.get(hostId).kill_switch_seen;
  }

  /** Reads the state when its turn comes, so the last thing that a host hears is what counts. */
  async function tell(session: CoreSession, hello?: HostHello): Promise<void> {
    const { hostId } = session;
    const engaged = killEngaged();
    const sent = isOurs(hostId);
    const there = hello?.killSwitch;
    if (hello) setOwn(hostId, isItsOwn(hostId, hello.killSwitch, hello.killSwitchHere));
    // It is stopped already, and stays so when the switch of this desktop is released by itself.
    if (engaged ? own.has(hostId) || (sent && there !== false) : !sent) return;
    (engaged ? engaging : releasing).add(hostId);
    try {
      const seen = sync.get(hostId).kill_switch_seen;
      await session.call.hostlink.killSwitch({
        engaged,
        ...(!engaged && seen > 0 ? { seen } : {}),
      });
      db.write((tx) => sync.set(tx, hostId, { kill_switch_sent: engaged ? 'engaged' : 'off' }));
    } finally {
      engaging.delete(hostId);
    }
  }
  function inTurn(session: CoreSession, hello?: HostHello): Promise<void> {
    const mine = (turns.get(session.hostId) ?? Promise.resolve())
      .catch(() => undefined)
      .then(() => tell(session, hello));
    turns.set(session.hostId, mine);
    return mine;
  }

  /** The state of the switch stays owed. After an update the host gets it like every other one. */
  function frozen(hostId: string): void {
    const session = cores.frozen(hostId);
    if (!session || !killEngaged()) return;
    session.call.system.v1.stopRuns({}).catch((error: unknown) => {
      logger.warn('the runs of a frozen host were not stopped', { hostId, error });
    });
  }
  function toAll(): void {
    for (const hostId of hosts.all() as string[]) {
      background(hostId, (session) => inTurn(session));
      frozen(hostId);
    }
  }

  return {
    /** Reconnect step 2, before every other call. */
    reconnect(session: CoreSession, hello: HostHello): Promise<void> {
      releasing.delete(session.hostId);
      return inTurn(session, hello);
    },
    /**
     * The host refused a run for a switch that is off here. True when it was the one of this
     * desktop: it is told how that stands, and may be asked once more.
     */
    async refused(session: CoreSession): Promise<boolean> {
      const { hostId } = session;
      if (own.has(hostId)) return false;
      // A refusal can be older than the release that has just gone out. It is only said once.
      if (isOurs(hostId) || releasing.delete(hostId)) {
        await inTurn(session);
        return true;
      }
      setOwn(hostId, true);
      return false;
    },
    /** What the stream of a linked host says. Nothing from a version that does not say it. */
    heard(hostId: string, on: boolean | undefined, time?: number): void {
      if (on === undefined) return;
      if (!on) releasing.delete(hostId);
      const itsOwn = isItsOwn(hostId, on, time);
      // What was on its way when the release went out says nothing new.
      if (itsOwn && time === undefined && releasing.has(hostId)) return;
      setOwn(hostId, itsOwn);
    },
    changed: toAll,
    frozen,
    /** Nothing new starts there. */
    isStopped: (hostId: string) => killEngaged() || own.has(hostId),
    isOwn: (hostId: string) => own.has(hostId),
    anyOwn: () => own.size > 0,
    /** A person at this desktop releases them. A host that is away is owed it (L22 §5.8). */
    releaseOwn(): void {
      const all = [...own];
      if (all.length === 0) return;
      db.write((tx) => {
        for (const hostId of all) {
          const seen = here.get(hostId);
          sync.set(tx, hostId, {
            kill_switch_sent: 'engaged',
            ...(seen === undefined ? {} : { kill_switch_seen: seen }),
          });
        }
      });
      // The release goes first. What waits for these hosts comes after it on the same link.
      toAll();
      for (const hostId of all) setOwn(hostId, false);
    },
    forget(hostId: string): void {
      own.delete(hostId);
      here.delete(hostId);
    },
  };
}
export type HostKillSwitch = ReturnType<typeof createHostKillSwitch>;
