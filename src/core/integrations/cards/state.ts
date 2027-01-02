import type { Item } from './ports';

type Tone = NonNullable<Item['state']>['tone'];

/**
 * How the state of an item looks. The words are those that services use for a state; an unknown one
 * stays neutral. The label itself is never changed.
 */
const TONES: readonly (readonly [Tone, RegExp])[] = [
  [
    'danger',
    /^(?:error|errored|failed|failure|canceled by error|critical|fatal|alert|triggered|down|dead|unhealthy|uncollectible|past[_ ]due|blocked|changes[_ ]requested|declined|expired)$/i,
  ],
  [
    'warning',
    /^(?:warning|warn|acknowledged|degraded|at risk|paused|restarting|unresolved|pending review|in review|overdue|tentative|draft|no data)$/i,
  ],
  [
    'success',
    /^(?:ready|done|complete|completed|closed|merged|resolved|paid|active|ok|success|succeeded|successful|running|up|healthy|approved|confirmed|published|available|accepted|deployed|production|fulfilled)$/i,
  ],
  [
    'info',
    /^(?:open|opened|building|queued|initializing|in[_ -]progress|started|processing|pending|scheduled|doing|waiting|sent|new)$/i,
  ],
];

export function toneOf(label: string): Tone {
  return TONES.find(([, words]) => words.test(label.trim()))?.[0] ?? 'neutral';
}
