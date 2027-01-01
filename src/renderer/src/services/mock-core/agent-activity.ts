import type { Agent, AgentActivity } from '@koda/contracts/entities/agent';
import { fixtureId } from './kernel';

/** What the agents of the web demo did (L10 §5.6.4): the keys and params that the Core writes. */

const MINUTE = 60_000;
const HOUR = 60;
const DAY = 24 * HOUR;

type Row = [
  minutesAgo: number,
  kind: AgentActivity['kind'],
  key: string,
  params: Params,
  conversation?: string,
];
type Params = Record<string, string>;

const replied = (at: number, conversation: string, slug: string): Row => [
  at,
  'message',
  'replied',
  { conversation },
  slug,
];
const failed = (at: number, conversation: string, code: string): Row => [
  at,
  'error',
  'run_failed',
  { conversation, code },
];
const moved = (at: number, key: string, state: string): Row => [
  at,
  'task',
  'task_moved',
  { key, status: '', state },
];
const used = (at: number, tool: string): Row => [at, 'tool', 'tool', { tool }];
const noted = (at: number, title: string): Row => [at, 'memory', 'remembered', { title }];
const ran = (at: number, routine: string, outcome: string): Row => [
  at,
  'routine',
  'routine_ran',
  { routine, outcome },
];

const ROWS: Record<string, Row[]> = {
  nova: [
    moved(3, 'KODA-44', 'in-progress'),
    replied(18, '#launch', 'launch'),
    noted(26, 'EU promo owners'),
    used(48, 'linear_create_issue'),
    ran(5 * HOUR, 'Morning digest', 'success'),
    failed(DAY, 'Nova', 'provider.auth_failed'),
    ran(DAY + 5 * HOUR, 'Morning digest', 'success'),
    replied(DAY + 7 * HOUR, 'Nova', 'dm-nova'),
    moved(2 * DAY, 'KODA-40', 'done'),
    ran(2 * DAY + 5 * HOUR, 'Morning digest', 'skipped'),
    replied(3 * DAY, '#launch', 'launch'),
    noted(4 * DAY, 'Short answers first'),
  ],
  rune: [
    replied(31, 'Rune', 'dm-rune'),
    moved(55, 'KODA-41', 'in-progress'),
    noted(62, 'Safari tap bug'),
    failed(DAY, 'Rune', 'run.interrupted'),
  ],
  echo: [
    replied(2 * HOUR, 'Echo', 'dm-echo'),
    ran(2 * DAY, 'Competitor watch', 'success'),
    noted(2 * DAY + 30, 'EU VAT display rule'),
  ],
  juno: [replied(34, 'Juno', 'dm-juno'), moved(5 * HOUR, 'KODA-39', 'done')],
  pixel: [moved(25, 'KODA-47', 'done'), replied(30, '#launch', 'launch')],
  sage: [ran(3 * DAY, 'Docs lint', 'success')],
  bolt: [
    ran(22, 'Hourly health check', 'failed'),
    replied(24, 'Bolt', 'dm-bolt'),
    used(40, 'git_push'),
  ],
};

/** The rows of one agent, newest first; none for an agent that the demo does not start with. */
export function activityRows(agentId: Agent['id'], slug: string, now: number): AgentActivity[] {
  return (ROWS[slug] ?? []).map(([minutesAgo, kind, key, params, conversation], index) => ({
    id: fixtureId('evt', `${slug}-${String(index)}`),
    at: new Date(now - minutesAgo * MINUTE).toISOString(),
    kind,
    summary: { key: `agent.feed.${key}`, params },
    ref: conversation ? { type: 'conversation', id: fixtureId('cnv', conversation) } : null,
  }));
}
