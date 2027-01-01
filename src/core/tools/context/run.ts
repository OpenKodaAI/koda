import * as z from 'zod';
import type { ArtifactRun } from '../../artifacts';
import type { Db } from '../../db';
import { KodaError } from '../../kernel';
import { DEFAULT_MAX_RESULT_TOKENS, GROUP_TIMEOUTS, type ToolCtx } from '../registry/spec';
import type { ContextTools } from './ports';

const Current = z.object({
  rootRunId: z.string(),
  conversationId: z.string(),
  conversationLabel: z.string().nullable(),
  instructionSource: z.string(),
  mode: z.string(),
  depth: z.int(),
  sources: z.string().nullable(),
});

export function runOf(db: Db, ctx: ToolCtx) {
  ctx.signal.throwIfAborted();
  const row = db.conn
    .prepare(
      `select r.root_run_id rootRunId, r.conversation_id conversationId, c.title conversationLabel,
          r.instruction_source instructionSource, r.permission_mode mode, r.chain_depth depth,
          t.sources sources
       from runs r join conversations c on c.id=r.conversation_id
       left join session_taint t on t.session_id=r.session_id
       where r.id=? and r.agent_id=? and r.session_id=?`,
    )
    .get(ctx.runId, ctx.agentId, ctx.sessionId);
  if (!row) throw new KodaError('guardrail.denied');
  const facts = Current.parse(row);
  return { ...facts, external: facts.instructionSource === 'external' };
}

export function artifactRun(db: Db, ctx: ToolCtx): ArtifactRun {
  const { conversationId, conversationLabel, external } = runOf(db, ctx);
  return {
    runId: ctx.runId,
    conversationId,
    external,
    ...(conversationLabel ? { conversationLabel } : {}),
  };
}

export function currentMessage(deps: ContextTools, ctx: ToolCtx) {
  const id = deps.messageOf(ctx.runId);
  if (!id) throw new KodaError('run.invalid_transition');
  return id;
}

export const base = {
  origin: 'native',
  timeout: GROUP_TIMEOUTS.files,
  maxResultTokens: DEFAULT_MAX_RESULT_TOKENS,
  taints: false,
  deferred: false,
  available: () => true,
} as const;

export const read = { ...base, classes: ['read'], concurrency: 'parallel' } as const;
export const write = { ...base, classes: ['write'], concurrency: 'serial' } as const;
export const searchView = {
  kind: 'search',
  labelKey: 'tool.label.searched',
  activityKey: 'tool.activity.searching',
  target: (i: { query: string }) => i.query,
} as const;
export const used = {
  kind: 'tool',
  labelKey: 'tool.label.used',
  activityKey: 'tool.activity.using',
} as const;
export const block = { ...used, kind: 'block' } as const;
export const reading = {
  kind: 'read',
  labelKey: 'tool.label.read',
  activityKey: 'tool.activity.reading',
} as const;
