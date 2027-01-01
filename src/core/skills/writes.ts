import { KodaError, asKodaError } from '../kernel';
import type { WriteTx } from '../db';
import { ask, resolve } from './approvals';
import { stageFiles } from './attachments';
import type { StoredFile } from './files';
import { receipt } from './receipt';
import { editable, read, requireAgent, type Context, type Draft, type Row } from './records';
import type { SkillsModule, SkillResult } from './ports';
import { append, create } from './versions';
import { needsApproval, parseRequest, requireRun, type Request } from './write-request';

function current(ctx: Context, r: Request) {
  const id = ctx.db.conn
    .prepare(
      `select id from skills where name=? and state='active' and
   (agent_id=? or (agent_id is null and ?=0))`,
    )
    .pluck()
    .get(r.input.name, r.agentId, Number(r.external));
  if (typeof id !== 'string') throw new KodaError('skill.not_available');
  return editable(read(ctx, id));
}

function revision(
  row: Row,
  r: Extract<Request, { op: 'revise_skill' }>,
  files: StoredFile[],
): Draft {
  const { title, description, instructions, tools, note } = r.input;
  return {
    name: row.name,
    title: title ?? row.title,
    description: description ?? row.description,
    instructions: instructions ?? row.instructions,
    tools: tools ?? row.tools,
    note,
    extra: row.extra,
    tainted: r.tainted || r.external || row.tainted,
    files: r.input.files ? files : row.files,
    trusted: false,
    author: 'agent',
    runId: r.runId,
  };
}

function record(
  ctx: Context,
  tx: WriteTx,
  r: Request,
  files: StoredFile[],
  prior?: Row,
): SkillResult {
  const principal = `agent:${r.agentId}` as const;
  const provenance = {
    runId: r.runId,
    trusted: false,
    author: 'agent' as const,
    tainted: r.tainted || r.external,
  };
  if (r.op === 'create_skill') {
    const { name, title, description, instructions, tools, scope } = r.input;
    const pending = needsApproval(r, scope === 'global');
    const row = create(
      ctx,
      tx,
      {
        ...provenance,
        name,
        title,
        description,
        instructions,
        tools: tools ?? [],
        files,
        extra: {},
        note: null,
      },
      {
        principal,
        source: 'custom',
        pending,
        target: scope === 'global' ? { scope } : { scope: 'agent', agentId: r.agentId },
        origin: { kind: 'agent', runId: r.runId },
      },
    );
    if (pending) ask(ctx, tx, r, row, null);
    return { skill_id: row.id, status: pending ? 'pending_approval' : 'created' };
  }
  const row = current(ctx, r);
  if (prior?.id !== row.id || prior.version !== row.version || prior.agentId !== row.agentId)
    throw new KodaError('db.conflict');
  const draft = revision(row, r, files);
  if (needsApproval(r, !row.agentId)) {
    ask(ctx, tx, r, row, draft);
    return { skill_id: row.id, status: 'pending_approval' };
  }
  const revised = append(ctx, tx, row, draft, principal);
  return { skill_id: row.id, version: revised.version, status: 'created' };
}

async function desktop(ctx: Context, r: Request, known?: Parameters<SkillsModule['replay']>[1]) {
  const result = receipt(ctx, r);
  const saved = result.beforeWrite();
  if (saved) return saved;
  if (known) {
    r.external ||= known.external;
    r.tainted ||= known.tainted;
    r.exposed ||= known.exposed;
    r.sources = [...new Set([...r.sources, ...known.sources.map((s) => ctx.redact(s))])];
  }
  requireAgent(ctx, r.agentId);
  requireRun(ctx, r);
  const before = r.op === 'revise_skill' ? current(ctx, r) : undefined;
  const stage = await stageFiles(
    ctx,
    (r.input.files ?? []).map((f) => ({ name: f.path, bytes: Buffer.from(f.text), mode: 0o644 })),
  );
  try {
    return ctx.db.write((tx) => {
      const previous = result.beforeWrite();
      if (previous) return previous;
      requireRun(ctx, r);
      return result.save(tx, record(ctx, tx, r, stage.files, before));
    });
  } finally {
    stage.release();
  }
}

export function createWrites(
  ctx: Context,
): Pick<SkillsModule, 'resolveApproval' | 'write' | 'replay'> {
  return {
    resolveApproval: (tx, id) => resolve(ctx, tx, id),
    async write(input) {
      const r = parseRequest(ctx, input);
      if (!ctx.host) return desktop(ctx, r);
      if (ctx.host.connected()) return ctx.host.send(r);
      await ctx.host.defer(r);
      return { skill_id: null, status: 'deferred', callId: r.callId };
    },
    async replay(input, known) {
      const request = parseRequest(ctx, input);
      try {
        return await desktop(ctx, request, known);
      } catch (error) {
        ctx.host?.refused(request, asKodaError(error).code);
        throw error;
      }
    },
  };
}
