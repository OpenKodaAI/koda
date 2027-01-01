import type { KeyText } from '@koda/contracts/text';
import type { Timers } from '../../transport/types';
import type { MockAgentLive } from './live';

/**
 * The idle activity simulator of the web build, moved from `app/activity/activity-engine.ts` into
 * the mock Core (L30 §5.2): agents the data marks as busy walk through plausible work (think →
 * work on a few things → reply → done → rest → again) and idle agents wake up now and then for one
 * round. It writes `agents.live` items through a port, so every avatar and status line follows
 * the stream as it will follow the real Core's. Activity lines are message keys with params
 * (L00 §4.5), translated by the view mapper. Timers and randomness are injected.
 */

/** The parts of an agent the simulator reads. */
export interface SimAgent {
  id: string;
  /** Fixture slug (`nova`): picks the agent's own work lines. */
  slug: string;
  mood: MockAgentLive['mood'];
  /** Title of a conversation the agent is in, for the thinking and replying lines. */
  conversation: string;
}

/** Where the simulator writes, and how it learns that a scripted run is driving an agent. */
export interface LivePort {
  set: (agentId: string, live: MockAgentLive) => void;
  /** True while a run of the agent is not terminal: the simulator leaves the agent alone. */
  driven: (agentId: string) => boolean;
}

/** Work lines per fixture slug and the shared ones (`AgentActivityScript` as message keys). */
export interface ActivityScript {
  work: Record<string, KeyText[]>;
  fallback: KeyText[];
}

const task = (key: string, title: string): KeyText => ({
  key: 'agent.activity.task',
  params: { key, title },
});
const tool = (verb: string, target: string): KeyText => ({
  key: `tool.activity.${verb}`,
  params: { target },
});

/** The web fixtures' work, as the keys the Core's live facts use (L10 §5.6.2, L08 §9.2). */
export const ACTIVITY_SCRIPT: ActivityScript = {
  work: {
    nova: [
      task('KODA-44', 'Split the launch work'),
      tool('reading', '#launch'),
      tool('editing', 'KODA-44'),
      tool('creating', 'launch-checklist.md'),
      tool('searching', 'team calendar'),
    ],
    rune: [
      tool('reading', 'src/checkout/validators.ts'),
      tool('editing', 'src/checkout/validators.ts'),
      tool('running', 'pnpm test tests/checkout'),
      tool('reading', 'Safari tap bug report'),
      task('KODA-41', 'Open the pull request'),
    ],
    echo: [
      tool('searching_web', 'EU VAT display rules'),
      tool('fetching', 'competitor pricing pages'),
      tool('reading', 'promo banner sources'),
    ],
    pixel: [
      tool('creating', 'banner variants'),
      tool('reading', 'promo banner contrast'),
      tool('editing', 'empty-state copy'),
    ],
  },
  fallback: [
    tool('reading', 'latest messages'),
    tool('searching', 'workspace'),
    tool('editing', 'notes.md'),
  ],
};

/** Durations in ms; ranges are jittered with the engine's random source. */
export interface ActivityTiming {
  step: readonly [number, number];
  speak: readonly [number, number];
  success: number;
  rest: readonly [number, number];
  wake: readonly [number, number];
  wakeChance: number;
  retry: number;
}

/** Calm on purpose: a sidebar of agents should feel alive at a glance, never busy. */
export const defaultTiming: ActivityTiming = {
  step: [4500, 8500],
  speak: [2600, 4000],
  success: 3200,
  rest: [12000, 24000],
  wake: [20000, 40000],
  wakeChance: 0.5,
  retry: 3000,
};

export interface ActivityEngineOptions {
  /** Read at start and on every wake tick, so agents created or removed later are followed. */
  agents: () => SimAgent[];
  port: LivePort;
  timers: Timers;
  random: () => number;
  script?: ActivityScript;
  timing?: Partial<ActivityTiming>;
}

export interface ActivityEngine {
  start: () => void;
  stop: () => void;
  /** While hidden nothing is scheduled; on return every agent picks up again. */
  setHidden: (hidden: boolean) => void;
}

const RESIDENT: ReadonlySet<string> = new Set(['thinking', 'working', 'speaking']);
const VISITOR: ReadonlySet<string> = new Set(['idle', 'success']);

interface Track {
  agent: SimAgent;
  resident: boolean;
  plan: { live: MockAgentLive; ms: number }[];
  cursor: number;
  timer: unknown;
  blocked: boolean;
}

const idle: MockAgentLive = { mood: 'idle', activity: null, workingCount: 0 };

export function createActivityEngine({
  agents,
  port,
  timers,
  random,
  script = ACTIVITY_SCRIPT,
  timing: overrides,
}: ActivityEngineOptions): ActivityEngine {
  const timing = { ...defaultTiming, ...overrides };
  const jitter = ([min, max]: readonly [number, number]) =>
    Math.round(min + random() * (max - min));

  const tracks = new Map<string, Track>();
  const clear = (handle: unknown) => {
    if (handle !== undefined) timers.clearTimeout(handle);
  };

  /** Adds tracks for new agents and drops those of removed ones. */
  const sync = () => {
    const current = agents();
    const ids = new Set(current.map((agent) => agent.id));
    for (const [id, track] of tracks) {
      if (ids.has(id)) continue;
      clear(track.timer);
      tracks.delete(id);
    }
    for (const agent of current) {
      const known = tracks.get(agent.id);
      if (known) {
        known.agent = { ...agent, mood: known.agent.mood };
        continue;
      }
      if (!RESIDENT.has(agent.mood) && !VISITOR.has(agent.mood)) continue;
      tracks.set(agent.id, {
        agent,
        resident: RESIDENT.has(agent.mood),
        plan: [],
        cursor: Math.floor(random() * 3),
        timer: undefined,
        blocked: false,
      });
    }
  };
  sync();

  let hidden = false;
  let running = false;
  let wakeTimer: unknown;

  const later = (track: Track, ms: number, run: () => void) => {
    clear(track.timer);
    track.timer = undefined;
    if (hidden || !running) return;
    track.timer = timers.setTimeout(() => {
      track.timer = undefined;
      run();
    }, ms);
  };

  const workLines = (track: Track) => {
    const own = script.work[track.agent.slug];
    return own && own.length > 0 ? own : script.fallback;
  };

  /** One round: think, work through two or three things, reply, done, then rest. */
  const round = (track: Track): Track['plan'] => {
    const lines = workLines(track);
    const count = 2 + Math.floor(random() * 2);
    const conversation = track.agent.conversation;
    const plan: Track['plan'] = [
      {
        live: {
          mood: 'thinking',
          activity: { key: 'agent.activity.thinking', params: { conversation } },
          workingCount: 1,
        },
        ms: Math.round(jitter(timing.step) * 0.6),
      },
    ];
    for (let i = 0; i < count; i++) {
      const activity = lines[track.cursor % lines.length] ?? null;
      track.cursor += 1;
      plan.push({ live: { mood: 'working', activity, workingCount: 1 }, ms: jitter(timing.step) });
    }
    plan.push({
      live: {
        mood: 'speaking',
        activity: { key: 'agent.activity.replying', params: { conversation } },
        workingCount: 1,
      },
      ms: jitter(timing.speak),
    });
    plan.push({ live: { mood: 'success', activity: null, workingCount: 0 }, ms: timing.success });
    plan.push({ live: idle, ms: track.resident ? jitter(timing.rest) : 0 });
    return plan;
  };

  const advance = (track: Track) => {
    if (!tracks.has(track.agent.id)) return;
    if (port.driven(track.agent.id)) {
      // A scripted run is driving this agent: drop the round and look again later.
      track.plan = [];
      track.blocked = true;
      later(track, timing.retry, () => advance(track));
      return;
    }
    if (track.blocked) {
      track.blocked = false;
      // The run just ended: let the agent rest before the next round.
      if (track.resident) {
        track.plan = [];
        later(track, jitter(timing.rest), () => advance(track));
        return;
      }
    }
    if (track.plan.length === 0) {
      if (!track.resident) return;
      track.plan = round(track);
    }
    const step = track.plan.shift();
    if (!step) return;
    port.set(track.agent.id, step.live);
    if (track.plan.length === 0 && !track.resident) return;
    later(track, step.ms, () => advance(track));
  };

  const wake = () => {
    clear(wakeTimer);
    wakeTimer = undefined;
    if (hidden || !running) return;
    wakeTimer = timers.setTimeout(() => {
      wakeTimer = undefined;
      sync();
      if (random() < timing.wakeChance) {
        const sleepers = [...tracks.values()].filter(
          (track) =>
            !track.resident &&
            track.plan.length === 0 &&
            track.timer === undefined &&
            !port.driven(track.agent.id),
        );
        const chosen = sleepers[Math.floor(random() * sleepers.length)];
        if (chosen) {
          chosen.plan = round(chosen);
          advance(chosen);
        }
      }
      wake();
    }, jitter(timing.wake));
  };

  const resume = () => {
    for (const track of tracks.values()) {
      if (track.plan.length > 0 || track.resident)
        later(track, Math.round(jitter(timing.step) * 0.5), () => advance(track));
      else if (track.agent.mood === 'success')
        later(track, timing.success, () => {
          if (!port.driven(track.agent.id)) port.set(track.agent.id, idle);
        });
    }
    wake();
  };

  return {
    start: () => {
      if (running) return;
      running = true;
      resume();
    },
    stop: () => {
      running = false;
      clear(wakeTimer);
      wakeTimer = undefined;
      for (const track of tracks.values()) {
        clear(track.timer);
        track.timer = undefined;
        track.plan = [];
      }
    },
    setHidden: (next) => {
      if (next === hidden) return;
      hidden = next;
      if (hidden) {
        clear(wakeTimer);
        wakeTimer = undefined;
        for (const track of tracks.values()) {
          clear(track.timer);
          track.timer = undefined;
        }
      } else if (running) resume();
    },
  };
}

/** A small seeded PRNG (mulberry32): the mock has no `Math.random` (AGENTS.md rule 4). */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}
