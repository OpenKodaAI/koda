import type { MainToCoreMessage } from '@koda/contracts/host-bridge';
import type { MainClock } from './crash-history';
import type { ChildEvents, CoreChild, SupervisorDeps, SupervisorUi } from './supervisor';

/** Test support for the supervisor (imported only by `*.test.ts`). */
export class FakeMainClock implements MainClock {
  private current = 1_000_000;
  private timers: { at: number; order: number; fn: () => void }[] = [];
  private order = 0;

  /** What someone set the clock by. */
  private set = 0;

  now(): number {
    return this.current + this.set;
  }

  monotonic(): number {
    return this.current;
  }

  /** The time service or the person sets the clock. No time passes. */
  setWall(ms: number): void {
    this.set = ms - this.current;
  }

  setTimer(ms: number, fn: () => void): () => void {
    const timer = { at: this.current + ms, order: this.order++, fn };
    this.timers.push(timer);
    return () => {
      this.timers = this.timers.filter((t) => t !== timer);
    };
  }

  advance(ms: number): void {
    const target = this.current + ms;
    for (;;) {
      const next = this.timers
        .filter((t) => t.at <= target)
        .sort((a, b) => a.at - b.at || a.order - b.order)[0];
      if (!next) break;
      this.timers = this.timers.filter((t) => t !== next);
      this.current = next.at;
      next.fn();
    }
    this.current = target;
  }
}

export interface FakeChild extends CoreChild<string> {
  readonly epoch: number;
  readonly safeMode: boolean;
  readonly posted: { message: MainToCoreMessage; transfer?: string[] }[];
  killed: boolean;
  /** The Core sends a message to main. */
  send(message: unknown): void;
  /** The process exits. */
  exit(code: number | null): void;
  /** Answers every ping posted so far. */
  pong(): void;
}

export function fakeCores() {
  const children: FakeChild[] = [];
  let ports = 0;
  const spawn: SupervisorDeps<string>['spawn'] = (args, events: ChildEvents) => {
    const posted: FakeChild['posted'] = [];
    let answered = 0;
    const child: FakeChild = {
      epoch: args.coreEpoch,
      safeMode: args.safeMode,
      pid: 100 + children.length,
      posted,
      killed: false,
      post: (message, transfer) => void posted.push({ message, ...(transfer ? { transfer } : {}) }),
      kill() {
        child.killed = true;
      },
      send: (message) => events.message(message),
      exit: (code) => events.exit(code),
      pong() {
        const pings = posted.filter((p) => p.message.type === 'call');
        for (const ping of pings.slice(answered)) {
          if (ping.message.type !== 'call') continue;
          events.message({
            type: 'reply',
            id: ping.message.id,
            ok: true,
            result: { state: 'ready', eventLoopLagMs: 0 },
          });
        }
        answered = pings.length;
      },
    };
    children.push(child);
    return child;
  };
  return {
    children,
    spawn,
    channel: () => ({ core: `core-${++ports}`, client: `client-${ports}` }),
    last(): FakeChild {
      const child = children.at(-1);
      if (!child) throw new Error('no core spawned');
      return child;
    },
  };
}

export function recordingUi() {
  const events: string[] = [];
  const ui: SupervisorUi = {
    updating: (show) => events.push(show ? 'updating:show' : 'updating:hide'),
    failed: (error) => events.push(`failed:${error?.code ?? 'exit'}`),
    blocked: (holder) => events.push(`blocked:${holder.pid}:${holder.kind}`),
  };
  return { ui, events };
}

export const READY = { type: 'ready', coreEpoch: 1, bootMs: 5, safeMode: false } as const;
