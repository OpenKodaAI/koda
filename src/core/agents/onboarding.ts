import type * as z from 'zod';
import type { CreateTeamInputSchema } from '@koda/contracts/rpc/agents';
import type { WriteTx } from '../db';
import { KodaError } from '../kernel';
import {
  agentChange,
  assertIdleForArchive,
  assertRoomForAgents,
  currentLead,
  emit,
  ensureOutputDir,
  otherAgentDirs,
  requireAgent,
  takenNames,
  type AgentsContext,
} from './context';
import { agentsRoot, pickOutputDir } from './folders';
import { signNewAgents } from './covered';
import { defaultPermissions, insertAgent } from './insert';
import { uniqueName } from './names';
import type { CallContext } from './ports';
import { starterSeed } from './seeds/starters';
import { agentOf } from './view';

/** `onboarding.createTeam` (L10 §5.10), idempotent per onboarding run (`idempotencyKey`). */

type Input = z.output<typeof CreateTeamInputSchema>;

interface Planned {
  starterId: Input['starters'][number]['id'];
  name: string;
  role: string;
  outputDir: string;
}

function recorded(ctx: AgentsContext, run: string): Map<string, string> {
  const rows = ctx.db.conn
    .prepare('select starter_id, agent_id from onboarding_created_agents where onboarding_run = ?')
    .all(run) as { starter_id: string; agent_id: string }[];
  return new Map(
    rows.filter((r) => ctx.store.get(r.agent_id)).map((r) => [r.starter_id, r.agent_id]),
  );
}

/** Names and folders of the starters this call creates (clashes get ` 2`, §5.10); in the tx. */
function plan(ctx: AgentsContext, root: string, input: Input, existing: Map<string, string>) {
  const taken = takenNames(ctx);
  const owned = otherAgentDirs(ctx);
  const planned: Planned[] = [];
  for (const s of input.starters) {
    if (existing.has(s.id)) continue;
    const name = uniqueName(s.name.trim().normalize('NFC'), taken);
    const outputDir = pickOutputDir(ctx.folders, root, name, owned);
    taken.push(name);
    owned.push(outputDir);
    planned.push({ starterId: s.id, name, role: s.role, outputDir });
  }
  return planned;
}

function setState(
  ctx: AgentsContext,
  tx: WriteTx,
  id: string,
  archive: boolean,
  call: CallContext,
): void {
  const row = requireAgent(ctx, id);
  if (archive === (row.state === 'archived')) return;
  if (archive) assertIdleForArchive(ctx, id);
  ctx.store.update(id, {
    state: archive ? 'archived' : (row.state_before_archive ?? 'active'),
    state_before_archive: archive ? (row.state as 'active' | 'paused') : null,
    rev: row.rev + 1,
    updated_at: ctx.clock.now(),
  });
  emit(ctx, tx, archive ? 'agent.archived' : 'agent.unarchived', call.principal, { agentId: id });
  ctx.feed.append(tx, [agentChange(id)]);
}

export async function createTeam(ctx: AgentsContext, input: Input, call: CallContext) {
  const run = input.idempotencyKey;
  const chosen =
    input.providerId && input.modelId
      ? { providerId: input.providerId, modelId: input.modelId }
      : ctx.catalog.defaultChat();
  const locale = await ctx.settings.agentLocale();
  const root = await agentsRoot(ctx.folders);

  // Everything below reads under the write lock, so a repeat of the run that started while this
  // one awaited sees what this one recorded (idempotent, §5.10).
  const { changeSeq, planned, existing } = ctx.db.write((tx) => {
    const existing = recorded(ctx, run);
    const planned = plan(ctx, root, input, existing);
    const selected = new Set<string>(input.starters.map((s) => s.id));
    const deselected = [...existing].filter(([starter]) => !selected.has(starter));
    const reactivated = [...existing].filter(
      ([starter, id]) => selected.has(starter) && ctx.store.get(id)?.state === 'archived',
    );
    const live = (id: string) => ctx.store.get(id)?.state !== 'archived';
    assertRoomForAgents(
      ctx,
      planned.length + reactivated.length - deselected.filter(([, id]) => live(id)).length,
    );
    for (const [, id] of deselected) {
      if (ctx.settings.leadAgentId() === id) ctx.settings.setLeadAgentId(tx, null, call.principal);
      setState(ctx, tx, id, true, call);
    }
    for (const [, id] of reactivated) setState(ctx, tx, id, false, call);
    const hadLead = currentLead(ctx) !== null;
    const record = ctx.db.conn.prepare(
      `insert into onboarding_created_agents (onboarding_run, starter_id, agent_id) values (?, ?, ?)
       on conflict (onboarding_run, starter_id) do update set agent_id = excluded.agent_id`,
    );
    for (const p of planned) {
      const seed = starterSeed(p.starterId);
      const id = insertAgent(
        ctx,
        tx,
        {
          name: p.name,
          role: p.role,
          description: seed.text[locale].description,
          mascot: seed.starter.mascot,
          providerId: chosen?.providerId ?? null,
          modelId: chosen?.modelId ?? null,
          effort: 'medium',
          instructions: seed.text[locale].instructions,
          author: 'template',
          outputDir: p.outputDir,
          origin: 'starter',
          originRef: p.starterId,
          permissions: defaultPermissions(ctx),
        },
        call.principal,
      );
      // Tool grants stay `off` (no rows); starter skill seeds arrive with L12 (M4).
      record.run(run, p.starterId, id);
      existing.set(p.starterId, id);
    }
    if (!hadLead) {
      const lead = selected.has('lead') ? existing.get('lead') : undefined;
      const first = existing.get(input.starters[0]?.id ?? 'lead');
      const pick = lead ?? first;
      if (pick) ctx.settings.setLeadAgentId(tx, pick, call.principal);
    }
    return { changeSeq: ctx.feed.head(), planned, existing };
  });

  await signNewAgents(
    ctx,
    planned.flatMap((p) => existing.get(p.starterId) ?? []),
  );
  for (const p of planned) {
    const id = existing.get(p.starterId);
    if (id) ensureOutputDir(ctx, ctx.covered?.storage(id).outputDir ?? p.outputDir, id);
  }
  const agents = input.starters.map((s) => {
    const id = existing.get(s.id);
    if (!id) throw new KodaError('core.internal', { detail: `starter ${s.id} has no agent` });
    return id;
  });
  for (const id of agents) await ctx.conversations.openDm(id, call.principal);
  return { value: agents.map((id) => agentOf(requireAgent(ctx, id), ctx.views)), changeSeq };
}
