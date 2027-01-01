import { removeRoutines } from './import-routines';
import { dirname } from 'node:path';
import type { ChangeEntry, WriteTx } from '../db';
import { KodaError } from '../kernel';
import {
  agentChange,
  assertIdleForArchive,
  assertRoomForAgents,
  claimLeadIfNone,
  emit,
  ensureOutputDir,
  releaseLead,
  requireAgent,
  type AgentsContext,
} from './context';
import type { CallContext } from './ports';
import type { AgentRow } from './store';
import { agentOf, mascotOf } from './view';

/** L10 §4.1 lifecycle: pause, resume, archive, unarchive, delete (§5.4), reorder. */

type Transition = 'pause' | 'resume' | 'unarchive';

const EVENTS = {
  pause: 'agent.paused',
  resume: 'agent.resumed',
  unarchive: 'agent.unarchived',
} as const;

function nextState(row: AgentRow, transition: Transition): AgentRow['state'] {
  if (transition === 'pause' && row.state === 'active') return 'paused';
  if (transition === 'resume' && row.state === 'paused') return 'active';
  if (transition === 'unarchive' && row.state === 'archived')
    return row.state_before_archive ?? 'active';
  throw new KodaError('agent.invalid_transition', { params: { from: row.state, transition } });
}

/** `pause`, `resume` and `unarchive`: one state change, one persisted event. */
export function transition(ctx: AgentsContext, id: string, kind: Transition, call: CallContext) {
  const changeSeq = ctx.db.write((tx) => {
    const row = requireAgent(ctx, id);
    const state = nextState(row, kind);
    if (kind === 'unarchive') assertRoomForAgents(ctx);
    ctx.store.update(id, {
      state,
      state_before_archive: kind === 'unarchive' ? null : row.state_before_archive,
      rev: row.rev + 1,
      updated_at: ctx.clock.now(),
    });
    emit(ctx, tx, EVENTS[kind], call.principal, { agentId: id });
    // §5.11: an agent back from the archive while no lead is set becomes the lead.
    if (kind === 'unarchive') {
      claimLeadIfNone(ctx, tx, id, call.principal);
      tx.afterCommit(() => ctx.artifacts?.outputChanged?.(id));
    }
    return ctx.feed.append(tx, [agentChange(id)]);
  });
  return { value: agentOf(requireAgent(ctx, id), ctx.views), changeSeq };
}

/**
 * `agents.archive`: refused with `agent.busy` while runs are active unless `cancelRuns`, and with
 * `agent.is_lead` for the lead while another non-archived agent exists (§5.11).
 */
export async function archive(
  ctx: AgentsContext,
  input: { id: string; cancelRuns?: boolean | undefined },
  call: CallContext,
) {
  const changeSeq = ctx.db.write((tx) => {
    const current = requireAgent(ctx, input.id);
    if (current.state === 'archived') {
      throw new KodaError('agent.invalid_transition', {
        params: { from: current.state, transition: 'archive' },
      });
    }
    if (!input.cancelRuns) assertIdleForArchive(ctx, current.id);
    releaseLead(ctx, tx, current, call.principal);
    if (input.cancelRuns) {
      ctx.runs.cancelRuns(current.id, tx);
      assertIdleForArchive(ctx, current.id);
    }
    ctx.store.update(current.id, {
      state: 'archived',
      state_before_archive: current.state === 'paused' ? 'paused' : 'active',
      rev: current.rev + 1,
      updated_at: ctx.clock.now(),
    });
    tx.afterCommit(() => ctx.artifacts?.outputChanged?.(current.id));
    emit(ctx, tx, 'agent.archived', call.principal, { agentId: current.id });
    return ctx.feed.append(tx, [agentChange(current.id)]);
  });
  return { value: agentOf(requireAgent(ctx, input.id), ctx.views), changeSeq };
}

/**
 * `agents.delete` (§5.4): the exact name (trimmed, case-sensitive), the lead rule, then
 * `state = 'deleting'` in its own transaction so a crash resumes the cascade at boot.
 */
export async function remove(
  ctx: AgentsContext,
  input: { id: string; confirmName: string },
  call: CallContext,
) {
  const row = requireAgent(ctx, input.id);
  if (input.confirmName.trim() !== row.name) throw new KodaError('agent.confirm_mismatch');
  ctx.db.write((tx) => {
    const current = requireAgent(ctx, input.id);
    if (current.state !== 'archived') releaseLead(ctx, tx, current, call.principal);
    else if (ctx.settings.leadAgentId() === current.id)
      ctx.settings.setLeadAgentId(tx, null, call.principal);
    ctx.store.update(current.id, { state: 'deleting', updated_at: ctx.clock.now() });
    ctx.feed.append(tx, [agentChange(current.id, 'delete')]);
  });
  const changeSeq = await finishDelete(ctx, input.id, call.principal);
  return { value: { ok: true as const }, changeSeq };
}

/**
 * The cascade of §5.4 for a `deleting` row: runs, DMs, memory, knowledge, artifacts and own
 * skills (L12 port, M4), then the row (its versions, extra folders, activity and onboarding rows
 * cascade), the tombstone and `agent.deleted`. Every step is idempotent. Steps whose owners land
 * later (routines, automations and tasks) join at their milestone.
 */
export async function finishDelete(
  ctx: AgentsContext,
  id: string,
  principal: CallContext['principal'] = 'system',
): Promise<number> {
  const row = ctx.store.getAny(id);
  if (!row || row.state !== 'deleting') return ctx.feed.head();
  ctx.runs.cancelRuns(id);
  await ctx.removeAgentServers?.(id, principal);
  await ctx.conversations.deleteDms(id);
  await ctx.skills.deleteForAgent(id);
  await ctx.artifacts?.trashAgent(id);
  await ctx.cleanupFolders?.(id);
  const finish = (tx: WriteTx) => {
    const current = ctx.store.getAny(id);
    if (!current || current.state !== 'deleting') return ctx.feed.head();
    ctx.db.conn
      .prepare(
        `insert into agent_tombstones (id, name, mascot, deleted_at) values (?, ?, ?, ?)
         on conflict (id) do update set name = excluded.name, mascot = excluded.mascot,
         deleted_at = excluded.deleted_at`,
      )
      .run(id, current.name, JSON.stringify(mascotOf(current)), ctx.clock.now());
    removeRoutines(tx, id);
    ctx.memory?.deleteForAgent(tx, id);
    ctx.knowledge?.deleteForAgent(tx, id);
    ctx.artifacts?.releaseAgent(tx, id);
    const grants = ctx.grants.list(id);
    ctx.store.remove(id);
    emit(ctx, tx, 'agent.deleted', principal, { agentId: id });
    const changes: ChangeEntry[] = grants.map(({ integrationId }) => ({
      topic: 'integrations',
      entityId: integrationId,
      op: 'upsert',
    }));
    if (changes.length) changes.push({ topic: 'tools', entityId: null, op: 'upsert' });
    return ctx.feed.append(tx, [...changes, agentChange(id, 'delete')]);
  };
  return ctx.covered ? ctx.covered.remove(id, principal, finish) : ctx.db.write(finish);
}

/** Resumes every cascade a crash interrupted (§6). */
export async function resumeDeletes(ctx: AgentsContext): Promise<void> {
  for (const id of ctx.store.deletingIds()) {
    try {
      await finishDelete(ctx, id);
    } catch (error) {
      // The row stays `deleting` and is retried at the next boot; the others go on.
      ctx.logger.error('agent delete cascade failed', { error, agentId: id });
    }
  }
}

/**
 * §6 "output folder not created": a folder whose `mkdir` failed after commit is created at boot,
 * when its parent exists (a folder on a missing drive or a removed parent is left alone).
 */
export function recreateOutputDirs(ctx: AgentsContext): void {
  for (const path of ctx.store.outputDirs()) {
    if (!ctx.fs.exists(path) && ctx.fs.exists(dirname(path))) ensureOutputDir(ctx, path);
  }
}

/** `agents.reorder`: `ids` must be exactly the non-archived agents, in their new order. */
export function reorder(ctx: AgentsContext, ids: readonly string[]) {
  const changeSeq = ctx.db.write((tx) => {
    const live = ctx.store.nonArchived().map((r) => r.id);
    const given = new Set(ids);
    if (
      given.size !== ids.length ||
      given.size !== live.length ||
      live.some((id) => !given.has(id))
    )
      throw new KodaError('agent.invalid', { params: { ids: 'order' } });
    const base = ctx.store.nextSortKey();
    ids.forEach((id, i) => ctx.store.update(id, { sort_key: base + i }));
    return ctx.feed.append(tx, [{ topic: 'agents', entityId: null, op: 'invalidate' }]);
  });
  return { value: { ok: true as const }, changeSeq };
}
