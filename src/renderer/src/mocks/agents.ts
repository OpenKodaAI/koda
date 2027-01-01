import type {
  Agent,
  AgentStorage,
  Artifact,
  ArtifactOrigin,
  ArtifactType,
  KnowledgeItem,
  MascotSpec,
  MemoryEntry,
  Routine,
  StorageBreakdown,
} from '@/domain';
import { skillsOf } from './skills';
import { ago, fromNow, DAY, HOUR } from './time';

const mascot = (
  seed: string,
  shape: MascotSpec['shape'],
  hue: MascotSpec['hue'],
  accessory: MascotSpec['accessory'] = 'none',
): MascotSpec => ({ seed, shape, hue, accessory });

type AgentSeed = Pick<
  Agent,
  | 'id'
  | 'name'
  | 'role'
  | 'description'
  | 'mascot'
  | 'mood'
  | 'modelId'
  | 'providerId'
  | 'instructions'
> &
  Partial<Agent>;

/* ------------------------------------------------------------------------------------------------
 * Shared building blocks. Every agent knows about the Friday launch; the rest is personal.
 * ---------------------------------------------------------------------------------------------- */

const launchMemory = (id: string): MemoryEntry => ({
  id: `${id}-m1`,
  title: 'Launch is Friday at 10:00',
  content: 'The public launch is scheduled for Friday 10:00 BRT. Freeze merges Thursday 18:00.',
  kind: 'project',
  source: 'agent',
  updatedAt: ago(3 * HOUR),
  pinned: true,
});

const shortAnswers = (id: string, n: number): MemoryEntry => ({
  id: `${id}-m${n}`,
  title: 'Prefers short answers',
  content: 'Maya wants the conclusion first, then at most three bullets of supporting detail.',
  kind: 'preference',
  source: 'user',
  updatedAt: ago(2 * DAY),
});

const memory = (
  id: string,
  n: number,
  kind: MemoryEntry['kind'],
  source: MemoryEntry['source'],
  title: string,
  content: string,
  minutesAgo: number,
  pinned?: boolean,
): MemoryEntry => ({
  id: `${id}-m${n}`,
  kind,
  source,
  title,
  content,
  updatedAt: ago(minutesAgo),
  pinned,
});

const coarseKind: Record<ArtifactType, Artifact['kind']> = {
  sheet: 'sheet',
  pdf: 'document',
  image: 'image',
  document: 'document',
  markdown: 'document',
  slides: 'slides',
  code: 'code',
  page: 'page',
  chart: 'image',
};

const fileSlug = (title: string) =>
  title
    .toLowerCase()
    .replace(/[^a-z0-9.]+/g, '-')
    .replace(/^-|-$/g, '');

const artifact = (
  agentId: string,
  n: number,
  item: Pick<
    Artifact,
    'title' | 'type' | 'source' | 'extension' | 'summary' | 'sizeBytes' | 'transparent'
  > & {
    minutesAgo: number;
    origin?: ArtifactOrigin;
  },
): Artifact => {
  const file = item.title.endsWith(`.${item.extension}`)
    ? fileSlug(item.title)
    : `${fileSlug(item.title)}.${item.extension}`;
  return {
    id: `${agentId}-a${n}`,
    title: item.title,
    kind: coarseKind[item.type],
    type: item.type,
    source: item.source,
    extension: item.extension,
    summary: item.summary,
    createdAt: ago(item.minutesAgo + 3 * DAY),
    updatedAt: ago(item.minutesAgo),
    sizeBytes: item.sizeBytes,
    agentId,
    origin: item.origin,
    path: `~/Koda/agents/${agentId}/${file}`,
    transparent: item.transparent,
  };
};

const GB = 1024 ** 3;

const storage = (
  agentId: string,
  limitGb: number | null,
  breakdown: StorageBreakdown,
  cleanedMinutesAgo?: number,
): AgentStorage => ({
  usedBytes: breakdown.artifacts + breakdown.memory + breakdown.knowledge + breakdown.cache,
  limitBytes: limitGb === null ? null : limitGb * GB,
  breakdown,
  outputDir: `~/Koda/agents/${agentId}`,
  restrictToOutputDir: true,
  extraDirs:
    agentId === 'rune'
      ? [
          { path: '~/code/acme-web', access: 'write' },
          { path: '~/Documents/specs', access: 'read' },
        ]
      : [],
  lastCleanedAt: cleanedMinutesAgo === undefined ? undefined : ago(cleanedMinutesAgo),
});

const knowledge = (
  id: string,
  n: number,
  item: Omit<KnowledgeItem, 'id' | 'addedAt'>,
  minutesAgo: number,
): KnowledgeItem => ({ id: `${id}-k${n}`, ...item, addedAt: ago(minutesAgo) });

const digestRoutine = (id: string): Routine => ({
  id: `${id}-r1`,
  name: 'Morning digest',
  instruction: 'Summarize what changed overnight and list anything that needs me.',
  trigger: { kind: 'schedule', cron: '0 9 * * 1-5', label: 'Weekdays 9:00 AM' },
  enabled: true,
  lastRunAt: ago(5 * HOUR),
  nextRunAt: fromNow(19 * HOUR),
});

/** Fills the long tail of agent config so each fixture only states what makes it distinct. */
function agent(seed: AgentSeed): Agent {
  const id = seed.id;
  return {
    effort: 'medium',
    memoryEnabled: true,
    memory: [launchMemory(id), shortAnswers(id, 2)],
    knowledge: [],
    tools: [
      { integrationId: 'github', access: 'read', requiresApproval: true },
      { integrationId: 'slack', access: 'read', requiresApproval: false },
    ],
    skills: skillsOf(id),
    disabledSkills: [],
    routines: [],
    artifacts: [],
    storage: storage(id, 5, { artifacts: 0, memory: 2_000_000, knowledge: 0, cache: 0 }),
    permissions: {
      mode: 'ask',
      canSendMessages: false,
      canSpendMoney: false,
      canDeleteFiles: false,
      canPublish: false,
      audience: 'only-me',
    },
    recentActivity: [],
    contextUsage: 0.34,
    workingCount: 0,
    createdAt: ago(30 * DAY),
    ...seed,
  };
}

/* ------------------------------------------------------------------------------------------------
 * The team
 * ---------------------------------------------------------------------------------------------- */

const nova = agent({
  id: 'nova',
  name: 'Nova',
  role: 'Team lead',
  mood: 'working',
  workingCount: 3,
  description: 'Breaks big asks into tasks, routes them to the right agent and keeps you posted.',
  activity: 'Splitting the launch work across the team',
  mascot: mascot('nova', 'diamond', 'tangerine', 'crown'),
  providerId: 'anthropic',
  modelId: 'claude-opus-5-5',
  effort: 'high',
  contextUsage: 0.58,
  createdAt: ago(64 * DAY),
  instructions:
    '# Role\nYou are Nova, the team lead. Turn requests into a short plan, delegate each part to the agent best suited for it, and report back with the outcome first.\n\n# How you work\n- Ask before anything that sends, spends, deletes or publishes.\n- Keep updates under five lines.\n- When two agents disagree, summarize both positions and recommend one.\n\n# Tone\nCalm, direct, no filler.',
  memory: [
    launchMemory('nova'),
    shortAnswers('nova', 2),
    memory(
      'nova',
      3,
      'project',
      'agent',
      'EU promo owners',
      'Rune builds the promo banner, Juno reviews, Pixel signs off on copy. Echo checks VAT wording per country.',
      5 * HOUR,
    ),
    memory(
      'nova',
      4,
      'feedback',
      'user',
      'Never push to main',
      'Always open a pull request. Direct pushes to main are blocked by branch protection.',
      6 * DAY,
    ),
    memory(
      'nova',
      5,
      'fact',
      'agent',
      'Staging URL',
      'Staging lives at staging.acme.dev and deploys from the release branch.',
      9 * DAY,
    ),
    memory(
      'nova',
      6,
      'preference',
      'user',
      'Standup in #eng',
      'Post the daily summary to #eng, not in a DM. Mention people only when they are blocked.',
      12 * DAY,
    ),
    memory(
      'nova',
      7,
      'project',
      'agent',
      'Pricing moves to config',
      'Pricing plans are read from config/pricing.json from now on (PR #412). No more hard-coded prices.',
      1 * DAY,
    ),
  ],
  knowledge: [
    knowledge(
      'nova',
      1,
      {
        kind: 'file',
        name: 'launch-runbook.md',
        location: '~/Koda/knowledge/launch-runbook.md',
        sizeBytes: 24_800,
        status: 'indexed',
      },
      4 * DAY,
    ),
    knowledge(
      'nova',
      2,
      {
        kind: 'link',
        name: 'Acme team handbook',
        location: 'https://handbook.acme.dev',
        status: 'indexed',
      },
      20 * DAY,
    ),
    knowledge(
      'nova',
      3,
      {
        kind: 'repo',
        name: 'acme/web',
        location: 'github.com/acme/web',
        sizeBytes: 182_000_000,
        status: 'indexing',
        progress: 0.62,
      },
      12,
    ),
    knowledge(
      'nova',
      4,
      {
        kind: 'file',
        name: 'q4-roadmap.xlsx',
        location: '~/Koda/knowledge/q4-roadmap.xlsx',
        sizeBytes: 380_000,
        status: 'failed',
      },
      1 * DAY,
    ),
    knowledge(
      'nova',
      5,
      {
        kind: 'folder',
        name: 'Product specs',
        location: 'https://www.notion.so/acme/product-specs',
        status: 'indexed',
        source: { brand: 'notion', itemCount: 18, sync: 'daily' },
      },
      6 * DAY,
    ),
  ],
  tools: [
    { integrationId: 'github', access: 'write', requiresApproval: true },
    { integrationId: 'slack', access: 'write', requiresApproval: true },
    { integrationId: 'linear', access: 'write', requiresApproval: false },
    { integrationId: 'notion', access: 'read', requiresApproval: false },
    { integrationId: 'gmail', access: 'off', requiresApproval: true },
  ],
  routines: [
    digestRoutine('nova'),
    {
      id: 'nova-r2',
      name: 'Triage new issues',
      instruction: 'Label the issue, estimate size and assign it to the right agent.',
      trigger: {
        kind: 'event',
        integrationId: 'github',
        event: 'issue.opened',
        label: 'New GitHub issue',
      },
      enabled: true,
      lastRunAt: ago(40),
    },
    {
      id: 'nova-r3',
      name: 'Friday launch check',
      instruction:
        'Confirm every launch task has an owner and a green check. Post the gaps in #eng.',
      trigger: { kind: 'schedule', cron: '0 16 * * 4', label: 'Thursdays 4:00 PM' },
      enabled: true,
      nextRunAt: fromNow(1 * DAY + 2 * HOUR),
    },
    {
      id: 'nova-r4',
      name: 'Weekly cleanup',
      instruction: 'Close stale branches and archive finished tasks.',
      trigger: { kind: 'schedule', cron: '0 18 * * 5', label: 'Fridays 6:00 PM' },
      enabled: false,
    },
  ],
  artifacts: [
    artifact('nova', 1, {
      title: 'Launch plan',
      type: 'document',
      source: 'microsoft',
      extension: 'docx',
      summary: 'Owners, timeline and rollback plan for Friday.',
      minutesAgo: 50,
      sizeBytes: 184_000,
      origin: { kind: 'conversation', id: 'launch', label: '#launch' },
    }),
    artifact('nova', 2, {
      title: 'Team capacity',
      type: 'sheet',
      source: 'microsoft',
      extension: 'xlsx',
      summary: 'Who is on what this week, with estimates.',
      minutesAgo: 1 * DAY,
      sizeBytes: 48_100,
      origin: { kind: 'task', id: 'task-1', label: 'KODA-44' },
    }),
    artifact('nova', 3, {
      title: 'Launch status',
      type: 'slides',
      source: 'microsoft',
      extension: 'pptx',
      summary: 'Six slides for the Thursday go/no-go.',
      minutesAgo: 3 * DAY,
      sizeBytes: 2_400_000,
      origin: { kind: 'conversation', id: 'launch', label: '#launch' },
    }),
    artifact('nova', 4, {
      title: 'Launch timeline',
      type: 'pdf',
      source: 'plain',
      extension: 'pdf',
      summary: 'Printable timeline with owners and checkpoints.',
      minutesAgo: 2 * HOUR,
      sizeBytes: 612_000,
    }),
    artifact('nova', 5, {
      title: 'Team tokens this week',
      type: 'chart',
      source: 'plain',
      extension: 'svg',
      summary: 'Tokens per agent per day, Monday to Sunday.',
      minutesAgo: 5 * HOUR,
      sizeBytes: 22_000,
    }),
    artifact('nova', 6, {
      title: 'Launch budget',
      type: 'sheet',
      source: 'google',
      extension: 'gsheet',
      summary: 'Spend by channel against the approved budget.',
      minutesAgo: 6 * HOUR,
      sizeBytes: 31_000,
      origin: { kind: 'conversation', id: 'dm-nova', label: 'Nova' },
    }),
    artifact('nova', 7, {
      title: 'Go-live checklist',
      type: 'markdown',
      source: 'plain',
      extension: 'md',
      summary: 'Twelve checks before we flip the flag.',
      minutesAgo: 8 * HOUR,
      sizeBytes: 5_200,
    }),
  ],
  storage: storage(
    'nova',
    5,
    { artifacts: 1_350_000_000, memory: 42_000_000, knowledge: 520_000_000, cache: 210_000_000 },
    3 * DAY,
  ),
  permissions: {
    mode: 'auto-edit',
    canSendMessages: true,
    canSpendMoney: false,
    canDeleteFiles: false,
    canPublish: false,
    audience: 'workspace',
  },
  stats: {
    messages: 412,
    tasksDone: 38,
  },
});

const rune = agent({
  id: 'rune',
  name: 'Rune',
  role: 'Builder',
  mood: 'thinking',
  workingCount: 1,
  description: 'Writes and ships code: features, fixes, tests and pull requests.',
  activity: 'Reading src/checkout/validators.ts',
  mascot: mascot('rune', 'square', 'moss', 'beanie'),
  providerId: 'anthropic',
  modelId: 'claude-opus-5-5',
  effort: 'high',
  contextUsage: 0.71,
  createdAt: ago(58 * DAY),
  permissions: {
    mode: 'full-access',
    canSendMessages: false,
    canSpendMoney: false,
    canDeleteFiles: true,
    canPublish: false,
    audience: 'only-me',
  },
  instructions:
    '# Role\nYou are Rune, a senior engineer. Make the smallest change that fully solves the problem, cover it with tests, and open a pull request.\n\n# Rules\n- Never push to main.\n- Run the test suite before saying something is done.\n- Explain trade-offs in the PR description, not in chat.',
  memory: [
    launchMemory('rune'),
    memory(
      'rune',
      2,
      'feedback',
      'user',
      'Never push to main',
      'Always open a pull request. Direct pushes to main are blocked by branch protection.',
      6 * DAY,
      true,
    ),
    memory(
      'rune',
      3,
      'fact',
      'agent',
      'Safari tap bug',
      'The pay button ignores the first tap on Safari because of a hover style on touch devices. See KODA-41.',
      40,
    ),
    memory(
      'rune',
      4,
      'preference',
      'user',
      'Vitest over Jest',
      'Use Vitest and Testing Library for new tests. Do not add Jest config.',
      10 * DAY,
    ),
    memory(
      'rune',
      5,
      'project',
      'agent',
      'Checkout lives in acme/web',
      'Checkout code is in src/checkout; validators share types with the API client.',
      15 * DAY,
    ),
    memory(
      'rune',
      6,
      'fact',
      'agent',
      'Test command',
      'pnpm test --filter checkout runs the checkout suite in about 40 seconds.',
      3 * DAY,
    ),
  ],
  knowledge: [
    knowledge(
      'rune',
      1,
      {
        kind: 'repo',
        name: 'acme/web',
        location: 'github.com/acme/web',
        sizeBytes: 182_000_000,
        status: 'indexed',
      },
      20 * DAY,
    ),
    knowledge(
      'rune',
      2,
      {
        kind: 'repo',
        name: 'acme/internal',
        location: 'github.com/acme/internal',
        sizeBytes: 64_000_000,
        status: 'indexing',
        progress: 0.38,
      },
      25,
    ),
    knowledge(
      'rune',
      3,
      {
        kind: 'link',
        name: 'Stripe API reference',
        location: 'https://docs.stripe.com/api',
        status: 'indexed',
      },
      9 * DAY,
    ),
    knowledge(
      'rune',
      4,
      {
        kind: 'file',
        name: 'checkout-architecture.md',
        location: '~/Koda/knowledge/checkout-architecture.md',
        sizeBytes: 31_200,
        status: 'indexed',
      },
      6 * DAY,
    ),
  ],
  tools: [
    { integrationId: 'github', access: 'write', requiresApproval: false },
    { integrationId: 'linear', access: 'write', requiresApproval: false },
    { integrationId: 'sentry', access: 'read', requiresApproval: false },
    { integrationId: 'vercel', access: 'read', requiresApproval: true },
    { integrationId: 'slack', access: 'off', requiresApproval: true },
  ],
  disabledSkills: ['sk-competitor-brief', 'sk-design-critique'],
  routines: [
    {
      id: 'rune-r1',
      name: 'Fix failing main',
      instruction: 'When main goes red, find the commit that broke it and open a fix PR.',
      trigger: {
        kind: 'event',
        integrationId: 'github',
        event: 'check_suite.failed',
        label: 'Check fails on main',
      },
      enabled: true,
      lastRunAt: ago(2 * DAY),
    },
    {
      id: 'rune-r2',
      name: 'Dependency bumps',
      instruction: 'Update patch versions, run the suite and open one grouped PR.',
      trigger: { kind: 'schedule', cron: '0 7 * * 1', label: 'Mondays 7:00 AM' },
      enabled: true,
      lastRunAt: ago(3 * DAY),
      nextRunAt: fromNow(4 * DAY),
    },
  ],
  artifacts: [
    artifact('rune', 1, {
      title: 'pricing-config.ts',
      type: 'code',
      source: 'plain',
      extension: 'ts',
      summary: 'Reads plans from config/pricing.json with schema checks.',
      minutesAgo: 35,
      sizeBytes: 4_200,
      origin: { kind: 'task', id: 'task-2', label: 'KODA-41' },
    }),
    artifact('rune', 2, {
      title: 'Safari tap investigation',
      type: 'markdown',
      source: 'plain',
      extension: 'md',
      summary: 'Repro steps, root cause and the fix for KODA-41.',
      minutesAgo: 2 * HOUR,
      sizeBytes: 7_800,
    }),
    artifact('rune', 3, {
      title: 'Checkout test plan',
      type: 'document',
      source: 'google',
      extension: 'gdoc',
      summary: '22 cases across cards, wallets and promo codes.',
      minutesAgo: 2 * DAY,
      sizeBytes: 11_300,
    }),
    artifact('rune', 4, {
      title: 'Bundle size report',
      type: 'sheet',
      source: 'plain',
      extension: 'csv',
      summary: 'Before/after sizes for the checkout chunk.',
      minutesAgo: 4 * DAY,
      sizeBytes: 6_000,
    }),
  ],
  storage: storage(
    'rune',
    10,
    { artifacts: 2_900_000_000, memory: 18_000_000, knowledge: 1_240_000_000, cache: 640_000_000 },
    1 * DAY,
  ),
  stats: {
    messages: 268,
    tasksDone: 54,
  },
});

const echo = agent({
  id: 'echo',
  name: 'Echo',
  role: 'Research',
  mood: 'idle',
  description: 'Finds, reads and compares sources, and always cites them.',
  mascot: mascot('echo', 'drop', 'sky', 'glasses'),
  providerId: 'xai',
  modelId: 'grok-4.7',
  contextUsage: 0.19,
  createdAt: ago(41 * DAY),
  instructions:
    '# Role\nYou are Echo, a researcher. Answer with evidence. Every claim links to its source.\n\n# Output\nLead with the answer, then a short table when comparing options.',
  memory: [
    launchMemory('echo'),
    shortAnswers('echo', 2),
    memory(
      'echo',
      3,
      'preference',
      'user',
      'Cite primary sources',
      'Prefer official docs and regulators over blog posts. Mark anything older than a year.',
      8 * DAY,
      true,
    ),
    memory(
      'echo',
      4,
      'fact',
      'agent',
      'EU VAT display rule',
      'Prices shown to EU consumers must include VAT. Germany and France checked; Spain pending.',
      2 * DAY,
    ),
  ],
  knowledge: [
    knowledge(
      'echo',
      1,
      {
        kind: 'link',
        name: 'EU consumer pricing directive',
        location: 'https://eur-lex.europa.eu/eli/dir/98/6',
        status: 'indexed',
      },
      3 * DAY,
    ),
    knowledge(
      'echo',
      2,
      {
        kind: 'folder',
        name: 'Competitor pricing',
        location: '~/Koda/research/pricing',
        sizeBytes: 12_400_000,
        status: 'indexed',
      },
      7 * DAY,
    ),
    knowledge(
      'echo',
      3,
      {
        kind: 'link',
        name: 'Stripe Tax docs',
        location: 'https://docs.stripe.com/tax',
        status: 'indexing',
        progress: 0.84,
      },
      6,
    ),
  ],
  tools: [
    { integrationId: 'notion', access: 'write', requiresApproval: false },
    { integrationId: 'slack', access: 'read', requiresApproval: false },
    { integrationId: 'github', access: 'off', requiresApproval: true },
  ],
  disabledSkills: ['sk-code-review-checklist', 'sk-pr-description', 'sk-incident-update'],
  routines: [
    {
      id: 'echo-r1',
      name: 'Competitor watch',
      instruction:
        'Check the five competitor pricing pages and report any change with a screenshot.',
      trigger: { kind: 'schedule', cron: '30 8 * * 1,4', label: 'Mon and Thu 8:30 AM' },
      enabled: true,
      lastRunAt: ago(2 * DAY),
      nextRunAt: fromNow(1 * DAY),
    },
  ],
  artifacts: [
    artifact('echo', 1, {
      title: 'EU VAT display rules',
      type: 'pdf',
      source: 'plain',
      extension: 'pdf',
      summary: 'What each EU market requires on the pricing page.',
      minutesAgo: 2 * DAY,
      sizeBytes: 1_480_000,
    }),
    artifact('echo', 2, {
      title: 'Pricing page comparison',
      type: 'sheet',
      source: 'google',
      extension: 'gsheet',
      summary: 'Five competitors, twelve plan attributes.',
      minutesAgo: 1 * DAY,
      sizeBytes: 91_000,
    }),
  ],
  storage: storage(
    'echo',
    null,
    { artifacts: 3_800_000_000, memory: 26_000_000, knowledge: 2_600_000_000, cache: 410_000_000 },
    9 * DAY,
  ),
  stats: {
    messages: 133,
    tasksDone: 17,
  },
});

const juno = agent({
  id: 'juno',
  name: 'Juno',
  role: 'Reviewer',
  mood: 'waiting',
  workingCount: 1,
  description: 'Reviews pull requests, watches CI and flags risky changes.',
  activity: 'Waiting for your call on PR #412',
  mascot: mascot('juno', 'cloud', 'iris', 'monocle'),
  providerId: 'openai',
  modelId: 'gpt-6-astra',
  contextUsage: 0.22,
  createdAt: ago(50 * DAY),
  instructions:
    '# Role\nYou are Juno, a code reviewer. Look for correctness bugs first, then clarity. Approve only when CI is green.',
  memory: [
    launchMemory('juno'),
    memory(
      'juno',
      2,
      'feedback',
      'user',
      'Block on missing tests',
      'Request changes when a bug fix has no regression test, even for one-liners.',
      4 * DAY,
      true,
    ),
    memory(
      'juno',
      3,
      'project',
      'agent',
      'PR #412 open question',
      'Pricing config is read at build time; unclear if ops can change it without a deploy. Asked Maya.',
      35,
    ),
    memory(
      'juno',
      4,
      'preference',
      'user',
      'Tone of reviews',
      'Be direct and kind. Suggest the fix inline instead of only describing the problem.',
      11 * DAY,
    ),
  ],
  knowledge: [
    knowledge(
      'juno',
      1,
      {
        kind: 'file',
        name: 'review-guidelines.md',
        location: '~/Koda/knowledge/review-guidelines.md',
        sizeBytes: 9_600,
        status: 'indexed',
      },
      14 * DAY,
    ),
    knowledge(
      'juno',
      2,
      {
        kind: 'repo',
        name: 'acme/web',
        location: 'github.com/acme/web',
        sizeBytes: 182_000_000,
        status: 'indexed',
      },
      20 * DAY,
    ),
  ],
  tools: [
    { integrationId: 'github', access: 'write', requiresApproval: true },
    { integrationId: 'slack', access: 'read', requiresApproval: false },
  ],
  disabledSkills: ['sk-competitor-brief', 'sk-design-critique', 'sk-weekly-summary'],
  routines: [
    {
      id: 'juno-r1',
      name: 'Review new pull requests',
      instruction:
        'Review every new PR in acme/web within ten minutes and leave a summary comment.',
      trigger: {
        kind: 'event',
        integrationId: 'github',
        event: 'pull_request.opened',
        label: 'New pull request',
      },
      enabled: true,
      lastRunAt: ago(35),
    },
    {
      id: 'juno-r2',
      name: 'Stale review nudge',
      instruction: 'List PRs waiting on review for more than a day and ping their owners.',
      trigger: { kind: 'webhook', label: 'Webhook' },
      enabled: false,
    },
  ],
  artifacts: [
    artifact('juno', 1, {
      title: 'Review of PR #412',
      type: 'markdown',
      source: 'plain',
      extension: 'md',
      summary: 'One change requested: pricing config reload.',
      minutesAgo: 35,
      sizeBytes: 3_900,
    }),
    artifact('juno', 2, {
      title: 'Risky changes this week',
      type: 'document',
      source: 'microsoft',
      extension: 'docx',
      summary: 'Three PRs touching payments, ranked by risk.',
      minutesAgo: 1 * DAY,
      sizeBytes: 52_000,
    }),
  ],
  storage: storage(
    'juno',
    1,
    { artifacts: 420_000_000, memory: 12_000_000, knowledge: 310_000_000, cache: 148_000_000 },
    14 * DAY,
  ),
  stats: {
    messages: 189,
    tasksDone: 46,
  },
});

const pixel = agent({
  id: 'pixel',
  name: 'Pixel',
  role: 'Design',
  mood: 'success',
  description: 'Critiques interfaces, drafts copy and produces visual assets.',
  mascot: mascot('pixel', 'star', 'orchid', 'earring'),
  providerId: 'anthropic',
  modelId: 'claude-sonnet-5-5',
  contextUsage: 0.12,
  createdAt: ago(33 * DAY),
  instructions:
    '# Role\nYou are Pixel, a product designer. Give specific, kind feedback and show the alternative rather than describing it.',
  memory: [
    launchMemory('pixel'),
    memory(
      'pixel',
      2,
      'fact',
      'agent',
      'Brand colors',
      'Acme uses near-black #111 text, one accent for CTAs, and no gradients in product UI.',
      9 * DAY,
      true,
    ),
    memory(
      'pixel',
      3,
      'preference',
      'user',
      'Sentence case',
      'All buttons and headings use sentence case. No exclamation marks in UI copy.',
      5 * DAY,
    ),
  ],
  knowledge: [
    knowledge(
      'pixel',
      1,
      {
        kind: 'file',
        name: 'brand-guidelines.pdf',
        location: '~/Koda/knowledge/brand-guidelines.pdf',
        sizeBytes: 4_200_000,
        status: 'indexed',
      },
      4 * DAY,
    ),
    knowledge(
      'pixel',
      2,
      {
        kind: 'link',
        name: 'Checkout Figma file',
        location: 'https://figma.com/file/acme-checkout',
        status: 'indexed',
      },
      2 * DAY,
    ),
    knowledge(
      'pixel',
      3,
      {
        kind: 'folder',
        name: 'Screenshots',
        location: '~/Koda/design/screens',
        sizeBytes: 86_000_000,
        status: 'failed',
      },
      3 * HOUR,
    ),
  ],
  tools: [
    { integrationId: 'figma', access: 'write', requiresApproval: false },
    { integrationId: 'notion', access: 'read', requiresApproval: false },
    { integrationId: 'slack', access: 'read', requiresApproval: false },
  ],
  disabledSkills: [
    'sk-code-review-checklist',
    'sk-pr-description',
    'sk-incident-update',
    'sk-bug-triage',
  ],
  routines: [],
  artifacts: [
    artifact('pixel', 1, {
      title: 'EU promo banner',
      type: 'image',
      source: 'plain',
      extension: 'png',
      summary: 'Three variants at 1200×300, light and dark.',
      minutesAgo: 25,
      sizeBytes: 820_000,
    }),
    artifact('pixel', 2, {
      title: 'Onboarding flow',
      type: 'page',
      source: 'plain',
      extension: 'html',
      summary: 'Interactive prototype of the three-step onboarding.',
      minutesAgo: 3 * DAY,
      sizeBytes: 146_000,
    }),
    artifact('pixel', 3, {
      title: 'Checkout copy review',
      type: 'document',
      source: 'google',
      extension: 'gdoc',
      summary: '14 suggestions, 9 accepted.',
      minutesAgo: 2 * DAY,
      sizeBytes: 6_700,
    }),
    artifact('pixel', 4, {
      title: 'Sticker set',
      type: 'image',
      source: 'plain',
      extension: 'png',
      summary: 'Transparent stickers for the launch post.',
      minutesAgo: 6 * HOUR,
      sizeBytes: 340_000,
      transparent: true,
    }),
    artifact('pixel', 5, {
      title: 'Design review deck',
      type: 'slides',
      source: 'google',
      extension: 'gslides',
      summary: 'Hero options and the reasoning behind each.',
      minutesAgo: 1 * DAY,
      sizeBytes: 3_100_000,
    }),
  ],
  storage: storage('pixel', 5, {
    artifacts: 4_210_000_000,
    memory: 9_000_000,
    knowledge: 600_000_000,
    cache: 560_000_000,
  }),
  stats: {
    messages: 97,
    tasksDone: 21,
  },
});

const sage = agent({
  id: 'sage',
  name: 'Sage',
  role: 'Docs',
  mood: 'sleeping',
  memoryEnabled: false,
  description: 'Keeps documentation, changelogs and release notes current.',
  mascot: mascot('sage', 'capsule', 'lagoon', 'scarf'),
  providerId: 'ollama',
  modelId: 'qwen3-coder:32b',
  effort: 'low',
  contextUsage: 0.05,
  createdAt: ago(22 * DAY),
  instructions:
    '# Role\nYou are Sage, a technical writer. Write for a reader who is new to the project.',
  memory: [],
  knowledge: [
    knowledge(
      'sage',
      1,
      {
        kind: 'folder',
        name: 'docs',
        location: '~/code/acme-web/docs',
        sizeBytes: 3_100_000,
        status: 'indexed',
      },
      10 * DAY,
    ),
  ],
  tools: [{ integrationId: 'github', access: 'read', requiresApproval: true }],
  disabledSkills: ['sk-design-critique', 'sk-incident-update'],
  routines: [
    {
      id: 'sage-r1',
      name: 'Release notes draft',
      instruction: 'Draft release notes for everything merged since the last tag.',
      trigger: {
        kind: 'event',
        integrationId: 'github',
        event: 'release.created',
        label: 'New release',
      },
      enabled: false,
    },
  ],
  artifacts: [
    artifact('sage', 1, {
      title: 'Changelog 2.14',
      type: 'markdown',
      source: 'plain',
      extension: 'md',
      summary: 'Draft for Friday, waiting for final PR list.',
      minutesAgo: 2 * DAY,
      sizeBytes: 4_100,
    }),
  ],
  storage: storage(
    'sage',
    1,
    { artifacts: 64_000_000, memory: 6_000_000, knowledge: 90_000_000, cache: 21_000_000 },
    2 * DAY,
  ),
  stats: {
    messages: 24,
    tasksDone: 6,
  },
});

const bolt = agent({
  id: 'bolt',
  name: 'Bolt',
  role: 'CI watch',
  mood: 'error',
  description: 'Watches pipelines, retries flaky jobs and explains failures.',
  activity: 'e2e/cart.spec failed twice on main',
  mascot: mascot('bolt', 'bean', 'coral', 'headphones'),
  providerId: 'openai',
  modelId: 'gpt-6-mini',
  effort: 'low',
  contextUsage: 0.41,
  createdAt: ago(18 * DAY),
  instructions:
    '# Role\nYou are Bolt. When a pipeline fails, find the first real error, say whether it is flaky, and propose the fix.',
  memory: [
    memory(
      'bolt',
      1,
      'fact',
      'agent',
      'cart.spec is flaky on WebKit',
      'Fails ~1 in 8 runs on WebKit because of an animation timing race. Retry once before paging.',
      2 * HOUR,
      true,
    ),
    memory(
      'bolt',
      2,
      'feedback',
      'user',
      'Retry only once',
      'Never retry a failed job more than once without telling someone.',
      7 * DAY,
    ),
    memory(
      'bolt',
      3,
      'project',
      'agent',
      'Pipeline owners',
      'acme/web pipelines belong to Rune; acme/internal to Nova.',
      14 * DAY,
    ),
  ],
  knowledge: [
    knowledge(
      'bolt',
      1,
      {
        kind: 'file',
        name: 'ci.yml',
        location: 'acme/web/.github/workflows/ci.yml',
        sizeBytes: 3_400,
        status: 'indexed',
      },
      9 * DAY,
    ),
    knowledge(
      'bolt',
      2,
      {
        kind: 'link',
        name: 'Flaky test dashboard',
        location: 'https://ci.acme.dev/flaky',
        status: 'failed',
      },
      1 * DAY,
    ),
  ],
  tools: [
    { integrationId: 'github', access: 'write', requiresApproval: false },
    { integrationId: 'sentry', access: 'read', requiresApproval: false },
    { integrationId: 'slack', access: 'write', requiresApproval: false },
  ],
  disabledSkills: [
    'sk-competitor-brief',
    'sk-design-critique',
    'sk-weekly-summary',
    'sk-summarize-document',
  ],
  routines: [
    {
      id: 'bolt-r1',
      name: 'Explain failed pipelines',
      instruction: 'When a pipeline fails, post the first real error and whether it looks flaky.',
      trigger: {
        kind: 'event',
        integrationId: 'github',
        event: 'workflow_run.failed',
        label: 'Pipeline fails',
      },
      enabled: true,
      lastRunAt: ago(14),
    },
    {
      id: 'bolt-r2',
      name: 'Hourly health check',
      instruction: 'Check that main is green and the last deploy succeeded.',
      trigger: { kind: 'schedule', cron: '0 * * * *', label: 'Every hour' },
      enabled: true,
      lastRunAt: ago(22),
      nextRunAt: fromNow(38),
    },
  ],
  artifacts: [
    artifact('bolt', 1, {
      title: 'cart.spec failure report',
      type: 'markdown',
      source: 'plain',
      extension: 'md',
      summary: 'Two failures on main, both WebKit, same race.',
      minutesAgo: 14,
      sizeBytes: 2_800,
    }),
    artifact('bolt', 2, {
      title: 'Flaky tests by week',
      type: 'chart',
      source: 'plain',
      extension: 'svg',
      summary: 'Retries per suite over the last six weeks.',
      minutesAgo: 1 * DAY,
      sizeBytes: 18_000,
    }),
  ],
  storage: storage(
    'bolt',
    2,
    { artifacts: 180_000_000, memory: 4_000_000, knowledge: 12_000_000, cache: 930_000_000 },
    20 * DAY,
  ),
  stats: {
    messages: 76,
    tasksDone: 12,
  },
});

export const agents: Agent[] = [nova, rune, echo, juno, pixel, sage, bolt];
