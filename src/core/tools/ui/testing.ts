import type { TaintState } from '@koda/contracts/entities/guardrails';
import type { MessageBlockEntity } from '@koda/contracts/entities/message-blocks';
import type { SessionEventType } from '@koda/contracts/entities/session-events';
import type { Db } from '../../db';
import type { RunFacts, SessionEventSink } from './deps';
import type { ToolCtx } from './spec';

/** Test helpers for package U's tools: seeded rows, a recording event sink, a fake `ToolCtx`. */

export function insertRow(db: Db, table: string, row: Record<string, unknown>): void {
  const cols = Object.keys(row);
  db.write((tx) =>
    tx.conn
      .prepare(
        `insert into ${table} (${cols.join(', ')}) values (${cols.map((c) => `@${c}`).join(', ')})`,
      )
      .run(row),
  );
}

/** One agent, a DM conversation, a session and a running run `run_1` (L06 rows). */
export function seedRun(db: Db, run: Record<string, unknown> = {}): void {
  insertRow(db, 'agents', {
    id: 'agt_1',
    name: 'Ada',
    name_key: 'ada',
    role: 'Writer',
    mascot_seed: 's',
    mascot_shape: 'bean',
    mascot_hue: 'fog',
    output_dir: '/out',
    sort_key: 1,
    created_at: 0,
    updated_at: 0,
  });
  insertRow(db, 'conversations', {
    id: 'cnv_1',
    kind: 'dm',
    title: 'Ada',
    lead_agent_id: 'agt_1',
    created_at: 0,
    updated_at: 0,
  });
  insertRow(db, 'sessions', {
    id: 'ses_1',
    conversation_id: 'cnv_1',
    opened_reason: 'new',
    seed: 'empty',
    created_at: 0,
  });
  insertRow(db, 'runs', {
    id: 'run_1',
    session_id: 'ses_1',
    conversation_id: 'cnv_1',
    agent_id: 'agt_1',
    trigger: 'user',
    initiating_principal: 'local-desktop',
    queue_ord: 1,
    runtime: 'native',
    model_id: 'prv_1:m',
    provider_connection_id: 'prv_1',
    effort: 'medium',
    permission_mode: 'ask',
    root_run_id: 'run_1',
    queued_at: 0,
    updated_at: 0,
    ...run,
  });
}

/** A tool step with its `tool_calls` row holding `args` (what `toolInputs.answer` checks). */
export function seedToolCall(db: Db, stepId: string, ord: number, tool: string, args: unknown) {
  insertRow(db, 'steps', {
    id: stepId,
    run_id: 'run_1',
    session_id: 'ses_1',
    ord,
    kind: 'tool',
    status: 'running',
    created_at: 0,
  });
  insertRow(db, 'tool_calls', {
    step_id: stepId,
    run_id: 'run_1',
    session_id: 'ses_1',
    agent_id: 'agt_1',
    tool_name: tool,
    args_json: JSON.stringify(args),
    args_digest: '0'.repeat(64),
    classes: '[]',
    status: 'running',
    view_kind: 'block',
    requested_at: 0,
  });
}

export interface RecordedEvent {
  sessionId: string;
  runId: string;
  stepId?: string | undefined;
  type: SessionEventType;
  payload: unknown;
  principal: string;
}

/** A session log that only records (S owns the real one). */
export function recordingEvents(): SessionEventSink & { events: RecordedEvent[] } {
  const events: RecordedEvent[] = [];
  return {
    events,
    append(_tx, event) {
      events.push(event);
    },
  };
}

export const seededRunFacts: RunFacts = {
  facts: (runId) =>
    runId === 'run_1' ? { sessionId: 'ses_1', conversationId: 'cnv_1' } : undefined,
};

export interface FakeCtx extends ToolCtx {
  blocks: MessageBlockEntity[];
  abort(): void;
}

/** A `ToolCtx` for `run_1` whose `showBlock` keeps the blocks in order (updates replace). */
export function fakeCtx(
  overrides: Partial<Omit<ToolCtx, 'showBlock' | 'signal'>> & { taint?: TaintState } = {},
): FakeCtx {
  const controller = new AbortController();
  const blocks: MessageBlockEntity[] = [];
  return {
    runId: 'run_1',
    rootRunId: 'run_1',
    stepId: 'stp_1',
    sessionId: 'ses_1',
    conversationId: 'cnv_1',
    agentId: 'agt_1',
    unattended: false,
    local: true,
    taint: 'clean',
    ...overrides,
    signal: controller.signal,
    abort: () => controller.abort(),
    blocks,
    showBlock(block, options) {
      const existing = options?.replace ? blocks.findIndex((b) => b.type === 'plan') : -1;
      const index = existing >= 0 ? existing : blocks.length;
      blocks[index] = block;
      return {
        index,
        update: (next) => {
          blocks[index] = next;
        },
      };
    },
  };
}
