import type { Agent } from '@koda/contracts/entities/agent';
import type { ImportReview } from '@koda/contracts/entities/agent-import';
import type { KnowledgeItem } from '@koda/contracts/entities/knowledge';
import type { MockContext } from '../handlers/types';
import type { MockState } from '../state';
import { fail } from '../kernel';
import { modelStatusOf } from '../providers-ops';
import { MockPackages, MockStages } from './packages';
import { reviewSkill } from './skill-library';
import { histories, type ArchiveConversation } from './archive-history';
import { byteCount } from './accounting';
import type { MockFile } from './files';

type Entry = ImportReview['knowledge'][number] & Pick<KnowledgeItem, 'origin'>;
type Saved = MockFile & { blobId: string; mime: string };
type Source = { entry: Entry; file?: Saved };

function knowledge(state: MockState, id: string, files: boolean): Source[] {
  return state.knowledge.owned(id).map(({ item, blobId }) => {
    const { name, kind, origin } = item;
    const location = origin === 'url' ? item.location : '';
    const entry = { name, kind, origin, location };
    if (!files || !blobId || origin !== 'upload') return { entry };
    const { bytes, mime } = state.files.blob(blobId);
    return { entry: { ...entry, sizeBytes: bytes.length }, file: { name, bytes, mime, blobId } };
  });
}

function notes(state: MockState, id: string) {
  return Array.from(state.memories.values())
    .filter((row) => row.agentId === id && row.status === 'active')
    .map(({ title, kind, content, pinned }) => ({ title, kind, content, pinned }));
}
function portable(agent: Agent) {
  const {
    id,
    name,
    role,
    description,
    mascot,
    tools,
    permissions,
    instructions,
    providerId,
    modelId,
    fallbackModelId,
    fallbackAllowCrossing,
    effort,
    temperature,
    maxOutputTokens,
    autoCompact,
    memoryEnabled,
    knowledgeAutoInject,
    disabledSkills,
    limits,
  } = agent;
  return {
    id,
    name,
    role,
    description,
    mascot,
    tools,
    permissions: { ...permissions, externalRuntimeAcks: [] },
    instructions,
    providerId,
    modelId,
    fallbackModelId,
    fallbackAllowCrossing,
    effort,
    temperature,
    maxOutputTokens,
    autoCompact,
    memoryEnabled,
    knowledgeAutoInject,
    disabledSkills,
    limits,
  };
}
type Include = { memory?: boolean; knowledgeFiles?: boolean; conversations?: boolean };
export function snapshot(ctx: MockContext, id: string, include: Include) {
  const { state } = ctx;
  return {
    agent: portable(state.agent(id)),
    skills: state.skills
      .active()
      .filter((g) => g.skill.agentId === id)
      .map(({ skill, assets }) => ({ skill, assets })),
    knowledge: knowledge(state, id, !!include.knowledgeFiles),
    memory: include.memory ? notes(state, id) : [],
    histories: include.conversations ? histories(ctx, id) : [],
  };
}
export type Package = ReturnType<typeof snapshot>;
export function select(pkg: Package, include: Include = {}): Package {
  return {
    ...pkg,
    memory: include.memory ? pkg.memory : [],
    histories: include.conversations ? pkg.histories : [],
    knowledge: include.knowledgeFiles
      ? pkg.knowledge
      : pkg.knowledge.map(({ entry: { sizeBytes: _size, ...entry } }) => ({ entry })),
  };
}

export function resolveModels(state: MockState, { agent }: Package) {
  const primary =
    modelStatusOf(state.providers, agent.providerId, agent.modelId) === 'ok' ? agent.modelId : null;
  const fallback = state.providers.models.find((m) => m.id === agent.fallbackModelId);
  const secondary =
    fallback && modelStatusOf(state.providers, fallback.connectionId, fallback.id) === 'ok'
      ? fallback.id
      : null;
  return {
    providerId: primary ? agent.providerId : null,
    modelId: primary,
    fallbackModelId: secondary,
  };
}
export function optOuts(state: MockState, pkg: Package) {
  const library = new Map(state.skills.library().map(({ skill }) => [skill.name, skill.id]));
  return [...new Set(pkg.agent.disabledSkills)].map((name) => ({ name, id: library.get(name) }));
}

function warnings(
  state: MockState,
  pkg: Package,
  unavailable: boolean,
  disabled: Stage['disabled'],
) {
  const keys = ['restricted'];
  if (unavailable) keys.push('modelUnavailable');
  if (pkg.knowledge.length) keys.push('untrustedKnowledge');
  if (state.agents.some((a) => a.name.toLowerCase() === pkg.agent.name.toLowerCase()))
    keys.push('nameTaken');
  if (pkg.memory.length) keys.push('pendingMemory');
  return [
    ...keys.map((k) => ({ key: 'agent.import.' + k })),
    ...disabled
      .filter((row) => !row.id)
      .map(({ name }) => ({ key: 'agent.import.missingDisabledSkill', params: { name } })),
  ];
}
function historyBytes(rows: ArchiveConversation[]) {
  const blobs = new Map<string, number>();
  let bytes = 0;
  for (const row of rows) {
    bytes += byteCount(
      JSON.stringify(row, (_key, value: unknown) =>
        value instanceof Uint8Array ? undefined : value,
      ),
    );
    for (const group of row.sessions)
      for (const line of group.lines)
        for (const copy of line.files) blobs.set(copy.blobId, copy.bytes.length);
  }
  for (const size of blobs.values()) bytes += size;
  return bytes;
}

export interface Stage {
  snapshot: Package;
  models: ReturnType<typeof resolveModels>;
  disabled: ReturnType<typeof optOuts>;
  review: ImportReview;
}
export class MockTransfers {
  readonly individual = new MockPackages<Package>();
  readonly workspace = new MockPackages<Package[]>();
  readonly inspections = new MockStages<Package[]>();
  readonly reviews = new MockStages<Stage>();
}

export function prepare(ctx: MockContext, pkg: Package, jobId?: ImportReview['jobId']): Stage {
  if (pkg.skills.length > 100 || pkg.knowledge.length > 200 || pkg.histories.length > 500)
    fail('import.too_large');
  const { state, kernel } = ctx;
  const models = resolveModels(state, pkg);
  const disabled = optOuts(state, pkg);
  const {
    name,
    role,
    description,
    mascot,
    modelId,
    tools,
    instructions,
    permissions,
    fallbackAllowCrossing,
  } = pkg.agent;
  const modelUnavailable =
    !models.modelId || (!!pkg.agent.fallbackModelId && !models.fallbackModelId);
  const review: ImportReview = {
    name,
    role,
    description,
    mascot,
    modelId,
    tools,
    instructions,
    permissions,
    fallbackAllowCrossing,
    importId: kernel.newId('imp'),
    expiresAt: new Date(kernel.now() + 3_600_000).toISOString(),
    modelUnavailable,
    skills: pkg.skills.map(reviewSkill),
    routines: [],
    knowledge: pkg.knowledge.map((k) => k.entry),
    memory: pkg.memory,
    conversationCount: pkg.histories.length,
    ...(jobId ? { jobId, conversationBytes: historyBytes(pkg.histories) } : {}),
    warnings: warnings(state, pkg, modelUnavailable, disabled),
  };
  return { snapshot: pkg, review, models, disabled };
}
export function publish(ctx: MockContext, items: Stage[]) {
  const { reviews } = ctx.state.transfers;
  for (const s of items)
    reviews.rows.set(s.review.importId, {
      data: s,
      client: ctx.clientId,
      expires: Date.parse(s.review.expiresAt),
    });
  return ctx.kernel.change('agents', null, 'invalidate');
}
