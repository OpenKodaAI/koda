/** One valid value per M7 entity, shared by the entity and procedure tests. */

const U = '01J00000000000000000000001';
export const M7_IDS = {
  task: `tsk_${U}`,
  event: `tev_${U}`,
  subtask: `sub_${U}`,
  link: U,
  source: `tsl_${U}`,
  outbox: `tso_${U}`,
  automation: `aut_${U}`,
  routine: `rtn_${U}`,
  automationRun: `arn_${U}`,
  subscription: `evs_${U}`,
  state: `wfs_${U}`,
  label: `lbl_${U}`,
  agent: `agt_${U}`,
  account: `acc_${U}`,
  repo: `rep_${U}`,
  run: `run_${U}`,
  conversation: `cnv_${U}`,
  message: `msg_${U}`,
  host: `hst_${U}`,
  approval: `apr_${U}`,
} as const;
const AT = '2026-12-01T10:00:00.000Z';

export const taskFixture = {
  id: M7_IDS.task,
  key: 'KODA-12',
  title: 'Fix the login',
  description: 'It fails on Windows.',
  status: 'needs-you',
  stateId: 'needs-you',
  priority: 'high',
  assigneeAgentId: M7_IDS.agent,
  labels: ['bug'],
  waitingReason: 'Which account?',
  subtasks: [{ id: M7_IDS.subtask, title: 'Reproduce', done: false }],
  links: [{ id: M7_IDS.link, kind: 'url', label: 'Docs', href: 'https://example.com' }],
  events: [
    {
      id: M7_IDS.event,
      at: AT,
      actor: { kind: 'external', name: 'Ana' },
      code: '::comment',
      text: '::status:done is only text here',
      via: 'external',
      undoable: false,
    },
  ],
  source: 'linear',
  repoId: M7_IDS.repo,
  external: {
    key: 'ENG-123',
    url: 'https://linear.app/x/ENG-123',
    linkId: M7_IDS.source,
    sync: 'held',
  },
  development: {
    branch: { repo: 'acme/web', name: 'koda-12-login', commits: null },
    pull: {
      repo: 'acme/web',
      number: 4,
      title: 'Fix login',
      stage: 'draft',
      checks: 'none',
      additions: null,
      deletions: null,
      href: '/code/x/pulls/4',
    },
    run: { agentId: M7_IDS.agent, state: 'stopped', summary: '', at: AT },
  },
  linkSuggestions: [
    {
      id: M7_IDS.link,
      repoId: M7_IDS.repo,
      kind: 'branch',
      ref: 'koda-12-other',
      foundIn: 'branch',
      createdAt: AT,
    },
  ],
  pushes: [
    {
      id: M7_IDS.outbox,
      field: 'comment',
      value: 'Done.',
      state: 'awaiting-user',
      reason: 'held_text',
      sources: ['web:example.com'],
      since: AT,
    },
  ],
  version: 3,
  createdAt: AT,
  updatedAt: AT,
};

export const workflowFixture = {
  states: [
    { id: 'planned', category: 'planned', hue: null },
    { id: M7_IDS.state, name: 'Staging', category: 'in-review', hue: 120 },
  ],
  labels: [{ id: M7_IDS.label, name: 'bug', hue: 20, group: 'type' }],
  rules: [
    'agent-started',
    'agent-question',
    'agent-finished',
    'agent-failed',
    'branch-created',
    'pr-draft',
    'pr-opened',
    'review-requested',
    'changes-requested',
    'pr-approved',
    'checks-failed',
    'pr-merged',
    'pr-closed',
  ].map((trigger) => ({ trigger, stateId: null })),
};

export const taskSourceFixture = {
  id: M7_IDS.source,
  source: 'jira',
  accountId: M7_IDS.account,
  scopeKind: 'jira-project',
  scopeId: '10001',
  scopeName: 'Engineering',
  transport: 'api',
  importMode: 'auto',
  filter: 'assignee = currentUser()',
  twoWay: true,
  pushAgentComments: false,
  pushAgentText: false,
  assignUpstream: false,
  stateMap: { in: { '3': 'in-progress' }, out: { 'in-progress': '3', backlog: null } },
  assigneeMap: { 'u-1': M7_IDS.agent },
  defaultAssigneeAgentId: null,
  state: 'paused',
  pausedReason: 'account',
  pendingPushes: 2,
  conflicts: 1,
  lastSyncedAt: null,
  createdAt: AT,
  updatedAt: AT,
};

export const automationRunFixture = {
  id: M7_IDS.automationRun,
  automationId: M7_IDS.automation,
  cause: 'schedule',
  status: 'success',
  startedAt: AT,
  endedAt: AT,
  durationSeconds: 12.5,
  summary: 'Three new issues.',
  tokens: 1200,
  billedUsd: null,
  equivalentUsd: 0.03,
  origin: 'local',
  runId: M7_IDS.run,
  conversationId: M7_IDS.conversation,
};

const definition = {
  name: 'Morning triage',
  description: '',
  trigger: {
    kind: 'schedule',
    label: 'Weekdays at 9:00',
    cron: '0 9 * * 1-5',
    tz: 'America/Sao_Paulo',
    missed: 'run-once',
    catchUpMax: 3,
    overlap: 'skip',
  },
  destination: { kind: 'conversation', label: '', conversationId: M7_IDS.conversation },
  enabled: true,
  maxRunSeconds: 600,
  maxRunsPerHour: 20,
  skipIfUnchanged: false,
  runsOnHost: true,
  hostId: M7_IDS.host,
  hostInstall: {
    hostId: M7_IDS.host,
    state: 'installed',
    revInstalled: 1,
    revWanted: 2,
    desktopFires: false,
    lastHostRunAt: null,
    desired: 'installed',
    controlOwed: true,
    lastSyncAt: null,
    leaseEndsAt: null,
  },
  createdAt: AT,
  updatedAt: AT,
  author: 'agent',
  authorRunId: M7_IDS.run,
};

export const automationFixture = {
  id: M7_IDS.automation,
  agentId: M7_IDS.agent,
  prompt: 'Triage the new issues.',
  runs: [automationRunFixture],
  ...definition,
};

export const routineFixture = {
  id: M7_IDS.routine,
  agentId: M7_IDS.agent,
  instruction: 'Triage the new issues.',
  ...definition,
};

export const eventSubscriptionFixture = {
  id: M7_IDS.subscription,
  source: 'github',
  accountId: M7_IDS.account,
  resource: `repo:${M7_IDS.repo}`,
  receiver: `host:${M7_IDS.host}`,
  state: 'verified',
  registration: 'koda',
  url: null,
  scheme: 'github',
  lastDeliveryAt: null,
  lastError: 'automation.subscription_unverified',
  usedBy: { automationIds: [M7_IDS.automation], taskLinkIds: [M7_IDS.source] },
};

export const eventCatalogFixture = [
  {
    source: 'stripe',
    accountIds: [M7_IDS.account],
    paths: { poll: true, webhook: true },
    needs: 'reachable-address',
    events: [{ name: 'invoice.paid', fields: ['amount'], scope: null }],
  },
];

export const bridgePairingsFixture = {
  pairings: [{ externalUserId: '42', label: 'Ana', isOwner: true, pairedAt: AT }],
  dropped: { unpaired: 3 },
  settings: {
    accountId: M7_IDS.account,
    transcribeVoice: false,
    senderHourlyLimit: 30,
    senderQueueLimit: 5,
    whatsappTemplate: { name: 'follow_up', language: 'pt_BR' },
  },
  state: 'online',
  readsGroupMessages: null,
};

export const channelMembersFixture = [{ agentId: M7_IDS.agent, role: 'lead', busy: false }];

export const workerFixture = {
  workerId: M7_IDS.run,
  runId: M7_IDS.run,
  workerConversationId: M7_IDS.conversation,
  name: 'Read the logs',
  state: 'waiting',
  at: AT,
};

export const messageMatchFixture = {
  messageId: M7_IDS.message,
  snippet: 'the login fails',
  ranges: [[4, 9]],
  at: AT,
};
