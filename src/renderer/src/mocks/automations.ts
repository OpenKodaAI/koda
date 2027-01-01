import type { Automation, AutomationRun } from '@/domain';
import { ago, fromNow, DAY, HOUR } from './time';

interface RunPlan {
  /** Minutes between runs. */
  every: number;
  /** Minutes ago of the newest run. */
  latest: number;
  count: number;
  /** Indexes (0 = newest) that failed / were skipped. */
  failed?: number[];
  skipped?: number[];
  seconds: [min: number, max: number];
  tokens: [min: number, max: number];
  /** USD per 1k tokens. */
  rate: number;
  summaries: string[];
  failures?: string[];
  skips?: string[];
}

/** Deterministic run history, newest first. */
function history(prefix: string, plan: RunPlan): AutomationRun[] {
  return Array.from({ length: plan.count }, (_, i) => {
    const wobble = ((i * 37 + prefix.length * 11) % 100) / 100;
    const failed = plan.failed?.includes(i);
    const skipped = plan.skipped?.includes(i);
    const tokens = skipped
      ? 0
      : Math.round(plan.tokens[0] + (plan.tokens[1] - plan.tokens[0]) * wobble);
    const seconds = skipped
      ? 2
      : Math.round(plan.seconds[0] + (plan.seconds[1] - plan.seconds[0]) * (1 - wobble));
    const pick = (list: string[] | undefined, fallback: string[]) => {
      const source = list && list.length > 0 ? list : fallback;
      return source[i % source.length]!;
    };
    return {
      id: `${prefix}-r${plan.count - i}`,
      startedAt: ago(plan.latest + i * plan.every),
      durationSeconds: failed ? Math.round(seconds * 0.6) : seconds,
      status: failed ? 'failed' : skipped ? 'skipped' : 'success',
      summary: failed
        ? pick(plan.failures, plan.summaries)
        : skipped
          ? pick(plan.skips, ['Nothing changed since the last run.'])
          : pick(plan.summaries, plan.summaries),
      tokens,
      costUsd: Math.round(((tokens / 1000) * plan.rate + Number.EPSILON) * 1000) / 1000,
    };
  });
}

/** Owned by features/automations. Ids are `auto-1`…. */
export const automations: Automation[] = [
  {
    id: 'auto-1',
    name: 'Morning digest',
    description: 'What changed overnight, what needs you today and what is at risk for Friday.',
    agentId: 'nova',
    trigger: { kind: 'schedule', cron: '0 9 * * 1-5', label: 'Weekdays 9:00 AM' },
    prompt:
      'Good morning. Summarize what changed since {{last_run}} across #launch, open pull requests and ' +
      'the task board. Start with anything that needs Maya today, then risks for the Friday launch ' +
      '(follow @/launch-checklist and flag what @Rune or @Juno still owe), then a short ' +
      '"done overnight" list. Keep it under 150 words.',
    destination: { kind: 'conversation', label: 'Nova' },
    enabled: true,
    runs: history('auto-1', {
      every: DAY,
      latest: 15 * HOUR,
      count: 16,
      failed: [6],
      seconds: [38, 74],
      tokens: [9_000, 16_000],
      rate: 0.009,
      summaries: [
        '3 things need you: EU promo copy, pricing fallback, Rune’s Safari fix review.',
        'Quiet night. #412 got a change request from Juno; e2e flaked once on main.',
        '2 PRs merged, the runbook is done, nothing blocking Friday.',
        'Pixel finished the Inbox empty state; Bolt opened a CI task for the address step.',
      ],
      failures: ['GitHub rate limit hit while reading pull requests.'],
    }),
    nextRunAt: fromNow(9 * HOUR),
    createdAt: ago(40 * DAY),
  },
  {
    id: 'auto-2',
    name: 'Triage new issues',
    description: 'Labels, de-duplicates and assigns every new issue in acme/web.',
    agentId: 'juno',
    trigger: {
      kind: 'event',
      integrationId: 'github',
      event: 'issues.opened',
      label: 'New GitHub issue',
    },
    prompt:
      'A new issue was opened: {{event.title}}.\n\nRead it, add labels (bug, feature, question, ' +
      'checkout, pricing), link duplicates and suggest an owner. If it looks like a launch blocker, ' +
      'tell Nova in #launch.',
    destination: { kind: 'inbox', label: 'Inbox' },
    enabled: true,
    runs: history('auto-2', {
      every: 7 * HOUR,
      latest: 2 * HOUR,
      count: 18,
      failed: [9],
      seconds: [12, 31],
      tokens: [3_000, 7_500],
      rate: 0.008,
      summaries: [
        '#1293 labelled bug, ci · linked to KODA-49 · suggested Bolt.',
        '#1290 labelled billing, eu-promo · suggested Rune.',
        '#1287 labelled bug, checkout · marked as launch blocker.',
        '#1284 duplicate of #1261 · closed with a note.',
        '#1281 labelled question · answered from the docs.',
      ],
      failures: ['Could not read the issue body (GitHub returned 502).'],
    }),
    createdAt: ago(32 * DAY),
  },
  {
    id: 'auto-3',
    name: 'Weekly usage report',
    description: 'Tokens, cost and busiest agents for the week, with a short trend note.',
    agentId: 'echo',
    trigger: { kind: 'schedule', cron: '0 8 * * 1', label: 'Mondays 8:00 AM' },
    prompt:
      'Build the weekly usage report for {{date}}: total tokens and cost, cost per agent, the three ' +
      'most expensive conversations, and one sentence on the trend versus last week.',
    destination: { kind: 'inbox', label: 'Inbox' },
    enabled: true,
    runs: history('auto-3', {
      every: 7 * DAY,
      latest: 3 * DAY + 1 * HOUR,
      count: 14,
      failed: [4],
      seconds: [62, 118],
      tokens: [18_000, 31_000],
      rate: 0.01,
      summaries: [
        '$84.20 this week (+12%). Rune is 41% of spend; launch prep explains the jump.',
        '$75.10 this week (−4%). Cache hits up after the prompt cleanup.',
        '$78.40 this week (+6%). Echo’s research runs doubled.',
      ],
      failures: ['Reports service timed out after 2 minutes.'],
    }),
    nextRunAt: fromNow(4 * DAY - 1 * HOUR),
    createdAt: ago(100 * DAY),
  },
  {
    id: 'auto-4',
    name: 'Watch CI on main',
    description: 'When a pipeline fails on main, find the cause and open a task.',
    agentId: 'bolt',
    trigger: {
      kind: 'event',
      integrationId: 'github',
      event: 'workflow_run.failed',
      label: 'CI fails on main',
    },
    prompt:
      'Pipeline {{event.title}} failed on main. Read the logs of the failing job, decide whether it ' +
      'is flaky or a real regression, and open a task with the evidence. Ping the author if it is real.',
    destination: { kind: 'conversation', label: 'Bolt' },
    enabled: true,
    runs: history('auto-4', {
      every: 11 * HOUR,
      latest: 9 * HOUR,
      count: 15,
      failed: [2, 7, 11],
      seconds: [24, 66],
      tokens: [6_000, 14_000],
      rate: 0.009,
      summaries: [
        'e2e failed at the address step — flaky. Opened KODA-49.',
        'lint failed on #88 merge — real. Pinged Rune.',
        'unit tests failed after a dependency bump — real. Reverted in #410.',
        'e2e timed out on runner startup — flaky, retried green.',
      ],
      failures: ['Logs were not available yet; gave up after 3 retries.'],
    }),
    createdAt: ago(60 * DAY),
  },
  {
    id: 'auto-5',
    name: 'Dependency updates',
    description: 'Groups safe dependency bumps into one pull request with release notes.',
    agentId: 'rune',
    trigger: { kind: 'schedule', cron: '0 6 * * 3', label: 'Wednesdays 6:00 AM' },
    prompt:
      'Check acme/web and acme/internal for outdated dependencies. Group patch and minor updates ' +
      'into one pull request per repo, run the tests, and list anything major separately.',
    destination: { kind: 'conversation', label: 'Rune' },
    enabled: true,
    runs: history('auto-5', {
      every: 7 * DAY,
      latest: DAY + 4 * HOUR,
      count: 14,
      failed: [1, 8],
      skipped: [5],
      seconds: [180, 420],
      tokens: [24_000, 52_000],
      rate: 0.011,
      summaries: [
        'Opened acme/web #411 with 9 updates; tests green.',
        'Opened acme/internal #86 with 4 updates; vite 8 listed as major.',
        'Opened acme/web #402 with 6 updates; tests green.',
      ],
      failures: ['Tests failed after bumping stripe-js; left the PR as draft.'],
    }),
    nextRunAt: fromNow(6 * DAY - 4 * HOUR),
    createdAt: ago(120 * DAY),
  },
  {
    id: 'auto-6',
    name: 'Release notes draft',
    description: 'Drafts release notes when a release tag is pushed.',
    agentId: 'sage',
    trigger: { kind: 'webhook', label: 'Webhook' },
    prompt:
      'A release was tagged: {{event.title}}. Draft release notes from the merged pull requests ' +
      'since the previous tag, grouped as New, Improved and Fixed. Plain language, no internal names.',
    destination: { kind: 'inbox', label: 'Inbox' },
    enabled: true,
    runs: history('auto-6', {
      every: 3 * DAY + 5 * HOUR,
      latest: 2 * DAY + 2 * HOUR,
      count: 14,
      failed: [10],
      seconds: [44, 96],
      tokens: [11_000, 22_000],
      rate: 0.01,
      summaries: [
        'v2.14.0 — 3 new, 5 improved, 7 fixed.',
        'v2.13.2 — 2 fixed (checkout rounding, Safari focus ring).',
        'v2.13.1 — 1 fixed (promo banner overlap).',
        'v2.13.0 — 4 new, 2 improved, 3 fixed.',
      ],
      failures: ['Tag pointed at a commit with no merged pull requests.'],
    }),
    createdAt: ago(80 * DAY),
  },
  {
    id: 'auto-7',
    name: 'Competitor pricing watch',
    description: 'Checks five competitor pricing pages and reports any change.',
    agentId: 'echo',
    trigger: { kind: 'schedule', cron: '0 7 * * *', label: 'Daily 7:00 AM' },
    prompt:
      'Visit the five competitor pricing pages in the research doc. Compare with yesterday’s ' +
      'snapshot and report only real changes: prices, plan names, trial length, promos.',
    destination: { kind: 'conversation', label: '#launch' },
    enabled: true,
    runs: history('auto-7', {
      every: DAY,
      latest: 17 * HOUR,
      count: 20,
      failed: [3, 12],
      skipped: [1, 2, 5, 6, 8, 9, 13, 15],
      seconds: [52, 140],
      tokens: [14_000, 26_000],
      rate: 0.009,
      summaries: [
        'Rival A added a launch-week promo: 25% off annual.',
        'Rival C raised Pro from $19 to $24 per seat.',
        'Rival B now offers a 30-day trial (was 14).',
      ],
      failures: ['Rival D blocked the request (403).'],
      skips: ['No changes on any of the five pages.'],
    }),
    nextRunAt: fromNow(7 * HOUR),
    createdAt: ago(25 * DAY),
  },
  {
    id: 'auto-8',
    name: 'Nightly cleanup',
    description: 'Removes merged worktrees and stale preview deployments.',
    agentId: 'bolt',
    trigger: { kind: 'schedule', cron: '0 2 * * *', label: 'Daily 2:00 AM' },
    prompt:
      'Remove worktrees whose branch was merged more than 2 days ago and delete preview deployments ' +
      'older than a week. List what you removed.',
    destination: { kind: 'none', label: 'Silent' },
    enabled: false,
    runs: history('auto-8', {
      every: DAY,
      latest: 4 * DAY + 22 * HOUR,
      count: 14,
      failed: [0, 1],
      seconds: [20, 48],
      tokens: [2_000, 4_500],
      rate: 0.006,
      summaries: [
        'Removed 2 worktrees and 5 preview deployments.',
        'Removed 1 worktree; no stale previews.',
        'Nothing to remove.',
      ],
      failures: ['Permission denied deleting preview deployments on Vercel.'],
    }),
    createdAt: ago(45 * DAY),
  },
];
