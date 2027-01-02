import { setImmediate as yieldTurn } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { isId, type Id } from '@koda/contracts/ids';
import { AgentNameSchema } from '@koda/contracts/entities/agent';
import type { WriteTx } from '../db';
import type { StagedHistory } from '../engine';
import { KodaError, slice } from '../kernel';
import { signNewAgents } from './covered';
import { assertRoomForAgents, ensureOutputDir, otherAgentDirs, requireAgent } from './context';
import { agentsRoot, pickOutputDir } from './folders';
import { defaultPermissions, insertAgent } from './insert';
import { invalid } from './package-format';
import { models, optOuts } from './package-review';
import type { AgentTransferService, TransferContext } from './transfer-ports';
import type { Stage } from './transfer-stage';
import type { Reviews } from './transfer-reviews';
import { agentOf } from './view';

type Commit = Parameters<AgentTransferService['importCommit']>[0];

function subset(items: string[], valid: Set<string>) {
  const values = new Set(items);
  if (values.size !== items.length || items.some((k) => !valid.has(k))) invalid();
  return values;
}

function decisions(s: Stage, input: Commit) {
  const agents = s.shown.skills;
  const names = new Set(agents.map((f) => f.name));
  if (names.size !== agents.length) invalid();
  const skills = subset(input.acceptSkills, names),
    trust = subset(input.trustScripts, skills);
  if (agents.some((f) => f.secretDetected && trust.has(f.name))) invalid();
  const indices = new Set(s.shown.memory.map((_, i) => String(i)));
  const accept =
    input.acceptMemory === 'all'
      ? indices
      : subset(input.acceptMemory === 'none' ? [] : input.acceptMemory, indices);
  const pin = subset(input.pinMemory, accept);
  return { skills, trust, memory: { accept: [...accept].map(Number), pin: [...pin].map(Number) } };
}

function insert(
  t: TransferContext,
  tx: WriteTx,
  s: Stage,
  agent: { id: Id<'agt'>; name: string },
  root: string,
) {
  const { name } = agent;
  const { agents: ctx } = t;
  const { identity, mascot, brain, instructions, limits } = s.agent;
  if (!isDeepStrictEqual(s.models, models(t, s.agent))) invalid();
  if (!isDeepStrictEqual(s.disabled, optOuts(t, s.agent))) invalid();
  assertRoomForAgents(ctx);
  const outputDir = pickOutputDir(ctx.folders, root, name, otherAgentDirs(ctx));
  const id = insertAgent(
    ctx,
    tx,
    {
      ...identity,
      name,
      mascot,
      instructions,
      effort: brain.effort,
      providerId: s.models.primary?.providerId ?? null,
      modelId: s.models.primary?.modelId ?? null,
      author: 'import',
      origin: 'imported',
      originRef: s.id,
      outputDir,
      permissions: { ...defaultPermissions(ctx), mode: 'ask' },
      extra: {
        fallback_model_id: s.models.fallback?.modelId ?? null,
        temperature: brain.temperature,
        max_output_tokens: brain.maxOutputTokens,
        compact_policy: brain.autoCompact,
        memory_enabled: Number(brain.memoryEnabled),
        knowledge_auto_inject: Number(brain.knowledgeAutoInject),
        ...(limits.taskLimit === undefined ? {} : { task_limit: limits.taskLimit }),
        ...(limits.maxSteps === undefined ? {} : { max_steps_per_run: limits.maxSteps }),
        ...(limits.maxRunMinutes === undefined ? {} : { max_run_minutes: limits.maxRunMinutes }),
      },
    },
    'local-desktop',
    agent.id,
  );
  return { id, outputDir };
}

function importKnowledge(t: TransferContext, tx: WriteTx, s: Stage, id: string) {
  const { knowledge } = t.agents;
  const links = s.shown.knowledge.filter((k) => k.origin === 'url');
  if (!s.refs.knowledge.size && !links.length) return;
  if (!knowledge) invalid();
  for (const [name, blob] of s.refs.knowledge) knowledge.importFile(tx, id, blob, name);
  for (const link of links) knowledge.importLink(tx, id, link.location);
}

function bind(
  t: TransferContext,
  tx: WriteTx,
  s: Stage,
  id: string,
  choice: ReturnType<typeof decisions>,
  history: StagedHistory | undefined,
) {
  const { agents: ctx } = t;
  if (!isId('agt', id)) invalid();
  // Imported requests are inert. The absent row means off and needs no reservation.
  const tools = s.agent.tools.map((g) => ({ ...g, access: 'off' as const }));
  ctx.grants.plan(id, tools, 'local-desktop').apply(tx, null);
  for (const plan of s.refs.plans) {
    const name = plan.review.name;
    if (choice.skills.has(name))
      plan.commit(tx, { scope: 'agent', agentId: id }, choice.trust.has(name));
  }
  ctx.skills.setDisabled(tx, id, [...s.disabled.keys()]);
  if (s.shown.memory.length) {
    const result = ctx.memory?.importNotes(tx, id, s.shown.memory, choice.memory);
    if (!result || result.dropped || result.ids.length !== s.shown.memory.length) invalid();
  }
  importKnowledge(t, tx, s, id);
  history?.publish(tx);
  tx.afterCommit(() => t.domainBus.emit('agent.imported', { agentId: id }));
}

async function verify(s: Stage, reviews: Reviews, replayed = false) {
  try {
    if (replayed) s.tree.recheck(s.checks);
    else await s.tree.verify(s.checks);
    await s.refs.verify();
  } catch {
    reviews.discard(s);
    invalid();
  }
}

function stagedHistory(t: TransferContext, s: Stage, agentId: string) {
  if (!s.histories) return undefined;
  const files: Parameters<typeof t.history.importStaged>[2] = (i, consume) => {
    const file = s.checks[i];
    if (!file || file.name !== 'conversations/' + i + '.json') invalid();
    s.tree.read(file, consume);
  };
  return t.history.importStaged(agentId, s.histories, files, s.refs.copiedBlobs);
}

/** The imports that write now. A second commit of the same review waits for the first. */
const writing = new WeakMap<Stage, Promise<unknown>>();

export async function commit(t: TransferContext, reviews: Reviews, input: Commit, client: string) {
  const s = reviews.get(input.importId, client);
  const before = writing.get(s);
  const next = (async () => {
    await before?.catch(() => undefined);
    return commitOne(t, reviews, input, client);
  })();
  writing.set(s, next);
  return next;
}

async function commitOne(t: TransferContext, reviews: Reviews, input: Commit, client: string) {
  const { agents: ctx } = t;
  const staged = () => reviews.get(input.importId, client);
  const s = staged(),
    choice = decisions(s, input);
  const name = AgentNameSchema.safeParse(input.name);
  if (!name.success) throw new KodaError('rpc.invalid_input');
  const root = await agentsRoot(ctx.folders);
  await verify(s, reviews);
  const id = ctx.ids.next('agt');
  const history = stagedHistory(t, s, id);
  // A long history first, in short transactions that nobody sees (R5503).
  const replay = async () => {
    const write = (tx: WriteTx) => {
      if (staged() !== s) invalid();
      return history?.write(tx, slice(ctx.clock));
    };
    while (history && ctx.db.write(write)) await yieldTurn();
  };
  const apply = () =>
    ctx.db.write((tx) => {
      // Another window may have committed, discarded or expired the review while hashing.
      if (staged() !== s) invalid();
      const result = insert(t, tx, s, { id, name: name.data }, root);
      bind(t, tx, s, result.id, choice, history);
      t.accounting.assertImportQuota(result.id);
      reviews.finish(tx, s, result.id);
      ctx.routines?.adopt(tx);
      // Each descriptor closes before the next conversation can be replayed.
      if (s.histories) s.tree.recheck(s.checks);
      return result;
    });
  let result;
  try {
    await replay();
    result = apply();
  } catch (error) {
    // A Core that closes meanwhile leaves this to its next start.
    try {
      history?.discard();
    } catch {
      ctx.logger.warn('an unfinished import stays hidden until the next start');
    }
    // An external change during replay must discard the stage after the transaction rolls back.
    if (s.histories) await verify(s, reviews, true);
    throw error;
  }
  await signNewAgents(ctx, [result.id]);
  ensureOutputDir(ctx, ctx.covered?.storage(result.id).outputDir ?? result.outputDir, result.id);
  const value = agentOf(requireAgent(ctx, result.id), ctx.views);
  return { value, changeSeq: ctx.feed.head() };
}
