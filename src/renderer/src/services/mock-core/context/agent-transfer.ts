import type { Agent } from '@koda/contracts/entities/agent';
import type { MemoryEntry } from '@koda/contracts/entities/memory';
import type { InputOf } from '../../procedures';
import type { MockContext } from '../handlers/types';
import type { MockState } from '../state';
import { assertRoom, outputDir } from '../handlers/agent-create';
import { checkName } from '../handlers/agents';
import { paginate } from '../handlers/lists';
import { fail, result } from '../kernel';
import { newAgent } from '../seed';
import { notifyMemory, validateMemory } from './memory';
import { makeItem, indexItem } from './library';
import { prepareSkills } from './skill-import';
import { storeSkill } from './skill-library';
import { restoreHistory } from './archive-history';
import { snapshot, prepare, publish, resolveModels, optOuts, type Stage } from './agent-package';
import { measureAgent } from './accounting';
import type { ContextHandlers } from './types';

type Choice = InputOf<'agents.importCommit'>;
function subset(picks: string[], allowed: Set<string>) {
  const selected = new Set(picks);
  if (selected.size !== picks.length || picks.some((key) => !allowed.has(key)))
    fail('import.invalid');
  return selected;
}

function selectedSkills(state: MockState, id: Agent['id'], stage: Stage, input: Choice) {
  const choices = subset(input.acceptSkills, new Set(stage.review.skills.map((g) => g.name)));
  const trusted = subset(input.trustScripts, choices);
  if (stage.review.skills.some((g) => g.secretDetected && trusted.has(g.name)))
    fail('import.invalid');
  return prepareSkills(
    state,
    stage.snapshot.skills,
    Array.from(choices, (name) => ({
      name,
      placement: { scope: 'agent', agentId: id },
      trustScripts: trusted.has(name),
    })),
    id,
  );
}

function selectedMemory(ctx: MockContext, id: Agent['id'], stage: Stage, input: Choice) {
  const all = new Set(stage.review.memory.map((_, index) => String(index)));
  const choices = input.acceptMemory;
  const active = choices === 'all' ? all : subset(choices === 'none' ? [] : choices, all);
  const pin = subset(input.pinMemory, active);
  const rows = new Map<string, MemoryEntry>();
  stage.review.memory.forEach((text, index) => {
    const row: MemoryEntry = {
      ...text,
      id: ctx.kernel.newId('mem'),
      agentId: id,
      scope: 'agent',
      source: 'import',
      tainted: true,
      reviewedAt: null,
      updatedAt: ctx.kernel.iso(),
      status: active.has(String(index)) ? 'active' : 'pending',
      pinned: pin.has(String(index)),
    };
    validateMemory(rows, row);
    rows.set(row.id, row);
  });
  return rows;
}

function bindKnowledge(state: MockState, id: string, stage: Stage) {
  for (const { entry, file } of stage.snapshot.knowledge) {
    if (!file && entry.origin !== 'url') continue;
    const { name, origin, kind, location } = entry;
    const row = makeItem(
      state,
      id,
      { name, origin, kind, location: file ? name : location },
      file ? [file] : [],
      { readImages: 'off', transcribeMedia: false },
    );
    row.item.untrusted = true;
    if (file) {
      state.files.store(file, row.item.id);
      row.blobId = file.blobId;
    }
    indexItem(state, row);
  }
}

function restricted(ctx: MockContext, stage: Stage, name: string) {
  const id = ctx.kernel.newId('agt');
  assertRoom(ctx);
  checkName(ctx, id, name);
  if (JSON.stringify(resolveModels(ctx.state, stage.snapshot)) !== JSON.stringify(stage.models))
    fail('import.invalid');
  if (JSON.stringify(optOuts(ctx.state, stage.snapshot)) !== JSON.stringify(stage.disabled))
    fail('import.invalid');
  const base = newAgent(id, ctx.kernel.iso());
  const {
    permissions: _permissions,
    fallbackAllowCrossing: _cross,
    ...fields
  } = stage.snapshot.agent;
  return {
    ...base,
    ...fields,
    ...stage.models,
    disabledSkills: stage.disabled.filter((row) => row.id).map(({ name }) => name),
    id,
    name: name.trim(),
    tools: fields.tools.map((tool) => ({ ...tool, access: 'off' as const })),
    storage: { ...base.storage, outputDir: outputDir(ctx, name) },
  } satisfies Agent;
}
function commit(input: Choice, ctx: MockContext) {
  const { state, kernel } = ctx;
  const reviews = state.transfers.reviews;
  const stage = reviews.get(ctx, input.importId);
  const agent = restricted(ctx, stage, input.name);
  const skills = selectedSkills(state, agent.id, stage, input);
  const rows = selectedMemory(ctx, agent.id, stage, input);
  state.putAgent(agent);
  for (const guide of skills) storeSkill(state, guide, 'import');
  for (const row of rows.values()) state.memories.set(row.id, row);
  if (rows.size) notifyMemory(state, agent.id);
  bindKnowledge(state, agent.id, stage);
  restoreHistory(ctx, agent.id, stage.snapshot.histories);
  reviews.rows.delete(input.importId);
  return result(state.agent(agent.id), kernel.change('agents', null, 'invalidate'));
}

export const agentTransferHandlers = {
  'agents.storage': ({ id, recount }, ctx) => measureAgent(ctx, id, recount),
  'agents.export': ({ id, include }, ctx) => {
    const data = snapshot(ctx, id, include);
    const path = ctx.state.transfers.individual.publish(ctx.state, 'agent.zip', data);
    return result(path, ctx.kernel.head);
  },
  'agents.importStage': ({ grant }, ctx) => {
    const data = ctx.state.transfers.individual.read(ctx, grant);
    const staged = prepare(ctx, data);
    return result(staged.review, publish(ctx, [staged]));
  },
  'agents.importReviews': (input, ctx) => {
    const { rows } = ctx.state.transfers.reviews;
    const items = Array.from(rows.values())
      .filter(
        (r) =>
          r.client === ctx.clientId &&
          r.expires > ctx.kernel.now() &&
          (!input.jobId || r.data.review.jobId === input.jobId),
      )
      .map((r) => r.data.review);
    return paginate(items, input, 20, 100);
  },
  'agents.importCommit': commit,
  'agents.importDiscard': ({ importId }, ctx) => {
    const { reviews } = ctx.state.transfers;
    reviews.get(ctx, importId);
    reviews.rows.delete(importId);
    return result({ ok: true as const }, ctx.kernel.change('agents', null, 'invalidate'));
  },
} satisfies ContextHandlers;
