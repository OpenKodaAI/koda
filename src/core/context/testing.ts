import { createHash } from 'node:crypto';
import type { ModelProfile } from '@koda/contracts/entities/model';
import type { TurnContextRef } from '@koda/contracts/entities/context';
import type { ToolClass } from '@koda/contracts/entities/tool';
import type { IdGenerator } from '../kernel';
import type { AssemblerPorts } from './index';
import type {
  AgentPromptInfo,
  ContextRun,
  ContextToolDefinition,
  EnvironmentFacts,
  HistoryEntry,
} from './ports';
import { blobIdOf, runIdOf, turnCategories } from './assembly/refs';

/**
 * Test-only fakes of the ports `core/context` consumes (S, T, G, agents, catalogue, storage).
 * Not exported from `index.ts`; only this module's `*.test.ts` files use them.
 */

export function testProfile(overrides: Partial<ModelProfile> = {}): ModelProfile {
  return {
    slug: 'claude-test',
    name: 'Claude Test',
    family: 'claude',
    kind: 'chat',
    tier: 'balanced',
    input: ['text'],
    output: ['text'],
    tools: true,
    structuredOutput: true,
    code: true,
    contextWindow: 200_000,
    maxOutput: 64_000,
    promptCaching: 'explicit',
    cacheTtls: ['5m', '1h'],
    nativeCompaction: null,
    contextEditing: false,
    nativeToolSearch: false,
    tokenCountEndpoint: false,
    webSearch: false,
    computerUse: null,
    efforts: [],
    defaultEffort: null,
    effortMap: {},
    runtime: 'native',
    deprecated: false,
    openWeights: false,
    ...overrides,
  };
}

export interface FakeWorld {
  ports: AssemblerPorts;
  runs: Map<string, ContextRun>;
  agent: AgentPromptInfo;
  env: EnvironmentFacts;
  tools: ContextToolDefinition[];
  visible: ToolClass[];
  profile: { current: ModelProfile };
  history: HistoryEntry[];
  texts: Map<string, string>;
  replyTo: Map<string, string>;
  handoff: { summary: string | null };
  payloads: Map<string, string>;
  blobs: Map<string, Uint8Array>;
  refs: Map<string, TurnContextRef>;
  /** Commits a fresh turn context as the runner would (the `turn.context` event). */
  commit(ref: TurnContextRef): void;
  timeZone: { current: string };
}

export function fakeTool(
  name: string,
  overrides: Partial<ContextToolDefinition> = {},
): ContextToolDefinition {
  return {
    name,
    description: `The ${name} tool.`,
    inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
    group: 'files',
    origin: 'native',
    originRef: null,
    effectiveClasses: ['read'],
    deferred: false,
    ...overrides,
  };
}

export function fakeWorld(seed: {
  agentId: string;
  sessionId: string;
  conversationId: string;
}): FakeWorld {
  const runs = new Map<string, ContextRun>();
  const agent: AgentPromptInfo = {
    agentId: seed.agentId,
    name: 'Ada',
    role: 'Writer',
    instructions: 'Write clearly and briefly.',
    instructionsVersion: 1,
    locale: 'en',
    maxOutputTokens: null,
    outputDir: '/out/ada',
    memoryEnabled: false,
    compactPolicy: 'auto',
    userName: 'Sam',
  };
  const env: EnvironmentFacts = {
    os: 'linux',
    shell: 'bash',
    hostAlias: 'this computer',
    workingDirectory: '/work',
    branch: null,
    projectInstructions: null,
  };
  const tools = [
    fakeTool('read_file'),
    fakeTool('tool_search', { group: 'meta', effectiveClasses: [] }),
  ];
  const visible: ToolClass[] = [
    'read',
    'write',
    'execute',
    'network',
    'send',
    'spend',
    'delete',
    'publish',
  ];
  const profile = { current: testProfile() };
  const history: HistoryEntry[] = [];
  const texts = new Map<string, string>();
  const replyTo = new Map<string, string>();
  const handoff = { summary: null as string | null };
  const payloads = new Map<string, string>();
  const blobs = new Map<string, Uint8Array>();
  const refs = new Map<string, TurnContextRef>();
  const timeZone = { current: 'UTC' };
  let envelopes = 0;

  const ports: AssemblerPorts = {
    runs: { run: (id) => runs.get(id) },
    agents: { forAgent: (id) => (id === agent.agentId ? { ...agent } : undefined) },
    environment: { forRun: () => ({ ...env }) },
    tools: {
      definitionsFor: (_runId, vis) =>
        tools.filter(
          (t) => t.effectiveClasses.length === 0 || t.effectiveClasses.some((c) => vis.includes(c)),
        ),
    },
    guardrails: { visibleClasses: () => visible },
    profiles: { profileOf: () => profile.current },
    messages: {
      history: () => history,
      text: (id) => texts.get(id),
      replyToOf: (id) => replyTo.get(id) ?? null,
      handoffSummary: () => handoff.summary,
      triggerPayload: (runId) => payloads.get(runId) ?? null,
    },
    turnContexts: {
      forRun: (runId) => refs.get(runId),
      put(_runId, bytes) {
        const sha256 = createHash('sha256').update(bytes).digest('hex');
        const blobId = `blb_${sha256}`;
        blobs.set(blobId, bytes);
        return Promise.resolve({ blobId, sha256 });
      },
      read: (blobId) => blobs.get(blobId),
    },
    envelope: {
      wrap(source, text) {
        envelopes += 1;
        const id = envelopes.toString(16).padStart(16, '0');
        const inner = text.replace(/<(\/?untrusted_content)/g, '&lt;$1');
        return `<untrusted_content id="${id}" source="${source}">\n${inner}\n</untrusted_content id="${id}">`;
      },
    },
    redactor: { redact: (text) => ({ text: text.replaceAll('sk-live-CANARY', '[redacted]') }) },
    timeZone: () => timeZone.current,
  };

  return {
    ports,
    runs,
    agent,
    env,
    tools,
    visible,
    profile,
    history,
    texts,
    replyTo,
    handoff,
    payloads,
    blobs,
    refs,
    timeZone,
    commit(ref) {
      refs.set(ref.runId, ref);
    },
  };
}

/** A native run of the seeded session (`anthropic` brand unless overridden). */
export function fakeRun(
  ids: IdGenerator,
  seed: { agentId: string; sessionId: string; conversationId: string },
  overrides: Partial<ContextRun> = {},
): ContextRun {
  return {
    runId: ids.next('run'),
    sessionId: seed.sessionId,
    conversationId: seed.conversationId,
    conversationKind: 'dm',
    agentId: seed.agentId,
    initiatingPrincipal: 'local-desktop',
    trigger: 'user',
    instructionSource: 'owner',
    unattended: false,
    permissionMode: 'ask',
    inputMessageId: null,
    runtime: 'native',
    modelId: 'prv_01JM0CK0000000000000000001:claude-test',
    modelSlug: 'claude-test',
    providerBrand: 'anthropic',
    autoCompact: 'inherit',
    sessionTainted: false,
    ...overrides,
  };
}

/** A stored ref for a run whose blob is gone (restore, L07 §6). */
export function missingRef(runId: string): TurnContextRef {
  return {
    runId: runIdOf(runId),
    blobId: blobIdOf(`blb_${'0'.repeat(64)}`),
    sha256: '0'.repeat(64),
    tokens: 0,
    categories: turnCategories(0),
  };
}
