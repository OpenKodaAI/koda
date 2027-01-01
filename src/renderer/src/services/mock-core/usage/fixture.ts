import type { SESSION_STEP_KINDS, SESSION_USAGE_STATUSES } from '@koda/contracts/entities/reports';
import type { UsageSource } from '@koda/contracts/entities/usage';
import { computeCost, ZERO_COUNTS } from '@koda/contracts/lib/usage-cost';
import { fixtureId } from '../kernel';
import { seededConnectionId, seededModelId } from '../providers-seed';
import type { MockState } from '../state';
import { dayStart } from './periods';
import type { LedgerRow } from './rows';

/**
 * The history of the demo workspace: sessions with the calls that made them. The reports, the bar
 * and the agent screens add up these rows, so no screen has a number of its own.
 */

export interface FixtureStep {
  id: `stp_${string}`;
  kind: (typeof SESSION_STEP_KINDS)[number];
  startedAt: number;
  endedAt: number;
}
export interface FixtureSession {
  id: `ses_${string}`;
  title: string;
  agentId: `agt_${string}`;
  startedAt: number;
  endedAt: number;
  status: (typeof SESSION_USAGE_STATUSES)[number];
  steps: FixtureStep[];
}

const HOUR = 3_600_000;
const DAYS = 180;
/** Sunday first, as `Date#getDay`. */
const WEEKDAY = [0.25, 0.95, 1, 1, 0.95, 0.9, 0.3];
const KINDS = ['plan', 'tool', 'tool', 'edit', 'tool', 'edit', 'test', 'reply'] as const;

interface Worker {
  slug: string;
  provider: string;
  models: string[];
  /** Thousands of tokens in a usual session. */
  size: number;
  titles: string[];
}
const WORKERS: Worker[] = [
  {
    slug: 'rune',
    provider: 'anthropic',
    models: ['claude-opus-5-5', 'claude-opus-5-5', 'claude-sonnet-5-5'],
    size: 1_900,
    titles: ['Fix issue #{n} on acme/web', 'Write tests for PR #{n}', 'Refactor checkout step {n}'],
  },
  {
    slug: 'nova',
    provider: 'anthropic',
    models: ['claude-opus-5-5', 'claude-haiku-5-5'],
    size: 900,
    titles: ['Morning digest', 'Plan launch task {n}', 'Triage new issues up to #{n}'],
  },
  {
    slug: 'pixel',
    provider: 'anthropic',
    models: ['claude-sonnet-5-5'],
    size: 700,
    titles: ['Empty state for screen {n}', 'Icon set {n} for promo badges'],
  },
  {
    slug: 'juno',
    provider: 'openai',
    models: ['gpt-6-astra'],
    size: 1_100,
    titles: ['Review PR #{n} on acme/web', 'Check accessibility of page {n}'],
  },
  {
    slug: 'bolt',
    provider: 'openai',
    models: ['gpt-6-mini'],
    size: 1_300,
    titles: ['Watch pipeline #{n}', 'Weekly cleanup of stale branches', 'Retry deploy #{n}'],
  },
  {
    slug: 'echo',
    provider: 'xai',
    models: ['grok-4.7'],
    size: 800,
    titles: ['Compare checkout conversion, week {n}', 'Research note {n} on EU VAT'],
  },
  {
    slug: 'sage',
    provider: 'ollama',
    models: ['qwen3-coder:32b'],
    size: 600,
    titles: ['Release notes for build {n}', 'Update API reference, part {n}'],
  },
];
/** Two thirds of the work belongs to the first repository. */
const PROJECTS = ['acme-web', 'acme-web', 'acme-web', 'acme-web', 'acme-internal', null];

/** mulberry32 of a string, so a day has the same work on every load. */
function random(seed: string): () => number {
  let state = 0x811c9dc5;
  for (let i = 0; i < seed.length; i += 1)
    state = Math.imul(state ^ seed.charCodeAt(i), 0x01000193);
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}
const pick = <T>(items: readonly T[], next: () => number): T => {
  const item = items[Math.floor(next() * items.length)];
  if (item === undefined) throw new RangeError('empty fixture list');
  return item;
};

type Call = Pick<LedgerRow, 'at' | 'purpose' | 'agentId' | 'projectId' | 'sessionId' | 'stepId'>;

function caller(state: MockState) {
  const sourceOf = (provider: string): UsageSource => {
    const id = seededConnectionId(provider);
    const kind = state.providers.credentialsOf(id)[0]?.kind;
    return kind === 'cli' ? 'subscription' : kind === 'local' ? 'local' : 'api';
  };
  return (
    key: string,
    call: Call,
    { provider, model, tokens }: { provider: string; model: string; tokens: number },
    next: () => number,
  ): LedgerRow => {
    const source = sourceOf(provider);
    const modelId = seededModelId(provider, model);
    const known = state.providers.models.find((row) => row.id === modelId);
    const cacheRead = Math.round(tokens * (0.3 + next() * 0.12));
    const output = Math.round(tokens * (0.11 + next() * 0.06));
    const cacheWrite = source === 'subscription' ? Math.round(tokens * 0.05) : 0;
    const input = Math.max(0, Math.round(tokens) - cacheRead - output - cacheWrite);
    const rule = known && state.providers.currentPrice(known);
    const counts = { ...ZERO_COUNTS, input, output, cacheRead, cacheWrite5m: cacheWrite };
    // Some calls of the past had no price yet, as with a model that is new in the catalogue.
    const unpriced = source === 'api' && next() < 0.02;
    return {
      ...call,
      id: fixtureId('use', key),
      runtime: source === 'subscription' ? 'claude-cli' : 'native',
      source,
      providerId: seededConnectionId(provider),
      modelId,
      modelLabel: known?.profile.name ?? model,
      runId: call.sessionId ? fixtureId('run', call.sessionId) : null,
      calls: source === 'subscription' ? null : Math.max(1, Math.round(tokens / 14_200)),
      input,
      output,
      cacheRead,
      cacheWrite,
      estimated: next() < 0.01,
      micro:
        source === 'local' ? 0 : unpriced || !rule ? null : computeCost(counts, {}, rule).micro,
    };
  };
}

export function buildFixture(state: MockState, now: number) {
  const rows: LedgerRow[] = [];
  const sessions: FixtureSession[] = [];
  const call = caller(state);

  function session(
    worker: Worker,
    key: string,
    startedAt: number,
    next: () => number,
    live: boolean,
  ) {
    const id = fixtureId('ses', `usage:${key}`);
    const agentId = fixtureId('agt', worker.slug);
    const project = pick(PROJECTS, next);
    const model = pick(worker.models, next);
    const total = worker.size * 1_000 * (0.35 + next() * 1.3);
    const count = 4 + Math.floor(next() * 5);
    const length = (60_000 + next() * 540_000) * (total / 1_000_000 + 0.4);
    const steps: FixtureStep[] = [];
    for (let i = 0; i < count; i += 1) {
      const at = Math.round(startedAt + i * length);
      if (at >= now) break;
      const kind = i === count - 1 ? 'reply' : pick(KINDS, next);
      const stepId = fixtureId('stp', `usage:${key}:${i}`);
      steps.push({
        id: stepId,
        kind,
        startedAt: at,
        endedAt: Math.min(now, Math.round(at + length)),
      });
      const projectId = project && fixtureId('rep', project);
      rows.push(
        call(
          `usage:${key}:${i}`,
          { at, purpose: 'chat', agentId, projectId, sessionId: id, stepId },
          { provider: worker.provider, model, tokens: (total / count) * (0.5 + next()) },
          next,
        ),
      );
    }
    // A long session was compacted once, which is a call outside its steps.
    const middle = count > 6 ? steps[3] : undefined;
    if (middle) {
      const at = middle.startedAt - 1_000;
      const inside = { at, purpose: 'compaction', agentId, sessionId: id, stepId: null };
      const projectId = project && fixtureId('rep', project);
      const work = { provider: worker.provider, model, tokens: total / count / 3 };
      rows.push(call(`usage:${key}:compact`, { ...inside, projectId }, work, next));
    }
    const outcome = next();
    sessions.push({
      id,
      title: pick(worker.titles, next).replace('{n}', String(60 + Math.floor(next() * 360))),
      agentId,
      startedAt,
      endedAt: steps.at(-1)?.endedAt ?? startedAt,
      status: live
        ? 'running'
        : outcome < 0.07
          ? 'failed'
          : outcome < 0.1
            ? 'stopped'
            : 'completed',
      steps,
    });
  }

  for (let back = DAYS - 1; back >= 0; back -= 1) {
    const day = dayStart(now, -back);
    const next = random(`day-${new Date(day).toDateString()}`);
    const busy = (WEEKDAY[new Date(day).getDay()] ?? 1) * Math.max(0.4, 1 - back * 0.003);
    for (const worker of WORKERS) {
      const works = next() < busy;
      const at = Math.round(day + (7.5 + next() * 12) * HOUR);
      if (works && at < now - HOUR) session(worker, `${worker.slug}:${back}`, at, next, false);
    }
    // Work that belongs to no session: a title, and the memory of this computer.
    const at = day + 9 * HOUR;
    if (at >= now) continue;
    const system = { at, agentId: null, projectId: null, sessionId: null, stepId: null };
    const small = { provider: 'openai', model: 'gpt-6-mini', tokens: 3_000 + next() * 9_000 };
    rows.push(call(`usage:title:${back}`, { ...system, purpose: 'title' }, small, next));
    rows.push(embedding(`usage:embed:${back}`, at, Math.round(20_000 + next() * 60_000)));
    if (back > 12 && back % 4 === 0) {
      const gone = { ...system, purpose: 'chat', agentId: fixtureId('agt', 'deleted') };
      const work = { provider: 'openai', model: 'gpt-6-astra', tokens: 200_000 + next() * 300_000 };
      rows.push(call(`usage:gone:${back}`, gone, work, next));
    }
  }
  const today = random(`now-${new Date(now).toDateString()}`);
  for (const [index, worker] of WORKERS.slice(0, 2).entries())
    session(worker, `${worker.slug}:now`, now - (18 + index * 14) * 60_000, today, true);
  rows.sort((a, b) => a.at - b.at);
  return { rows, sessions };
}

function embedding(key: string, at: number, input: number): LedgerRow {
  return {
    id: fixtureId('use', key),
    at,
    purpose: 'embedding',
    runtime: 'native',
    source: 'local',
    providerId: null,
    modelId: 'local:multilingual-e5-small',
    modelLabel: 'multilingual-e5-small',
    agentId: null,
    projectId: null,
    sessionId: null,
    runId: null,
    stepId: null,
    calls: 1,
    input,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    estimated: false,
    micro: 0,
  };
}
