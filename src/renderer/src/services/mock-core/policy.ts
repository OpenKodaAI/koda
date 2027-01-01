import type {
  Budget,
  DecisionAuditRow,
  EgressHost,
  GuardrailLimits,
  GuardrailRule,
} from '@koda/contracts/entities/guardrails';

const FETCH_HOSTS = [
  'pypi.org',
  'files.pythonhosted.org',
  'static.crates.io',
  'index.crates.io',
  'repo.maven.apache.org',
  'codeload.github.com',
  'objects.githubusercontent.com',
];
const WRITE_HOSTS = [
  'registry.npmjs.org',
  'registry.yarnpkg.com',
  'crates.io',
  'rubygems.org',
  'github.com',
  'gitlab.com',
  'proxy.golang.org',
  'sum.golang.org',
];

function seeded(host: string): EgressHost {
  return {
    host,
    class: FETCH_HOSTS.includes(host) ? 'fetch-only' : 'write-capable',
    scope: 'global',
    scopeId: null,
    source: 'default',
    createdAt: new Date(0).toISOString(),
  };
}

const DEFAULT_BUDGET = {
  warnRatio: 0.8,
  enabled: true,
  seeded: true,
  agentId: null,
  spentMicroUsd: null,
  state: 'ok',
} as const;

/** L09 §3.1. Each mock workspace starts with the two budgets and 15 hosts of guardrails_init. */
export class MockPolicy {
  readonly rules = new Map<string, GuardrailRule>();
  readonly audit: DecisionAuditRow[] = [];
  readonly hosts = [...FETCH_HOSTS, ...WRITE_HOSTS].map(seeded);
  readonly budgets: Budget[] = [
    {
      ...DEFAULT_BUDGET,
      id: 'bud_00000000000000000000000001',
      scope: 'run',
      limitMicroUsd: 5_000_000,
      limitTokens: 2_000_000,
      basis: 'equivalent',
    },
    {
      ...DEFAULT_BUDGET,
      id: 'bud_00000000000000000000000002',
      scope: 'agent-day',
      limitMicroUsd: 25_000_000,
      limitTokens: null,
      basis: 'billable',
    },
  ];
  readonly limits: GuardrailLimits = {
    attendedMinutes: 1_440,
    unattendedMinutes: 30,
    remoteCallMinutes: 10,
    unattendedWallMinutes: 30,
    identicalCalls: 3,
    repeatedCallResults: 3,
    consecutiveFailures: 10,
  };
  readonly sandbox = new Map([['local', { allowUnsandboxed: false, acknowledged: false }]]);
}
