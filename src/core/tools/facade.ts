import type * as z from 'zod';
import type {
  ShellJobOutputItemSchema,
  ShellJobView,
  ToolCallView,
  ToolClass,
  ToolDefinitionDetail,
  ToolDefinitionView,
  ToolOrigin,
} from '@koda/contracts/entities/tool';
import type { ChangeFeed, CommandResult, Db, EventStore, SettingsRepository } from '../db';
import { KodaError, toIso } from '../kernel';
import type { JobManager } from './jobs/jobs';
import { jobView, readJobRows } from './jobs/rows';
import { sessionTools, type SessionTools } from './meta/deferred';
import { readCall } from './pipeline/calls';
import type { ToolCoveredWrites } from './ports';
import { setOverride, type OverrideInput } from './registry/overrides';
import type { Registry } from './registry/registry';
import { parseClassList } from './registry/effective';
import type { ResultPage, ResultStore } from './result-store/result-store';

/** The facade `routes/tools.ts` serves (L08 §3: `tools.*`, `toolCalls.*`, `shellJobs.*`). */

type JobItem = z.infer<typeof ShellJobOutputItemSchema>;

export interface ToolsFacade {
  tools: {
    list(input: {
      agentId?: string | undefined;
      origin?: ToolOrigin | undefined;
      query?: string | undefined;
      cursor?: string | undefined;
      limit: number;
    }): { items: ToolDefinitionView[]; nextCursor: string | null };
    get(name: string): ToolDefinitionDetail;
    forSession(sessionId: string): SessionTools;
    setOverride(input: OverrideInput): Promise<CommandResult<ToolDefinitionView>>;
  };
  toolCalls: {
    get(stepId: string): ToolCallView;
    output(stepId: string, offset: number, limit: number): Promise<ResultPage>;
  };
  shellJobs: {
    list(sessionId: string, cursor?: string): { items: ShellJobView[]; nextCursor: string | null };
    kill(jobId: string): CommandResult<{ ok: true }>;
    output(jobId: string, after: number, signal: AbortSignal): AsyncGenerator<JobItem>;
  };
}

export interface FacadeDeps {
  settings: SettingsRepository;
  db: Db;
  feed: ChangeFeed;
  events: EventStore;
  covered: ToolCoveredWrites;
  registry: Registry;
  results: ResultStore;
  jobs: JobManager;
}

const CHUNK = 65_536;

function offsetOf(cursor: string | undefined): number {
  if (cursor === undefined) return 0;
  const n = /^o:(\d{1,9})$/.exec(cursor)?.[1];
  if (n === undefined) throw new KodaError('rpc.invalid_input', { detail: 'invalid: cursor' });
  return Number(n);
}

function pageOf<T>(all: readonly T[], cursor: string | undefined, limit: number) {
  const start = offsetOf(cursor);
  const items = all.slice(start, start + limit);
  const end = start + items.length;
  return { items, nextCursor: end < all.length ? `o:${end}` : null };
}

export function createToolsFacade(deps: FacadeDeps): ToolsFacade {
  return {
    tools: {
      list(input) {
        const needle = input.query?.toLowerCase();
        const all = deps.registry
          .list()
          .filter((v) => !input.origin || v.origin === input.origin)
          .filter(
            (v) =>
              !needle || v.name.includes(needle) || v.description.toLowerCase().includes(needle),
          );
        return pageOf(all, input.cursor, input.limit);
      },
      get: (name) => deps.registry.detail(name),
      forSession: (sessionId) => sessionTools(deps, { sessionId }),
      setOverride: (input) => setOverride(deps, input),
    },
    toolCalls: {
      get(stepId) {
        const row = readCall(deps.db, stepId);
        if (!row) throw new KodaError('tool.call_not_found', { params: { stepId } });
        const classes: ToolClass[] = parseClassList(row.classes) ?? [];
        const args: unknown = JSON.parse(row.args_json);
        return {
          stepId: row.step_id as ToolCallView['stepId'],
          runId: row.run_id as ToolCallView['runId'],
          sessionId: row.session_id as ToolCallView['sessionId'],
          toolName: row.tool_name,
          executor: row.executor,
          args,
          classes,
          status: row.status,
          decision: row.decision,
          decisionReason: row.decision_reason?.slice(0, 64) ?? null,
          approvalId: row.approval_id as ToolCallView['approvalId'],
          resolution: row.resolution,
          target: row.target,
          preview: row.result_preview,
          truncated: row.truncated === 1,
          resultBytes: row.result_bytes,
          timings: {
            requestedAt: toIso(row.requested_at),
            startedAt: row.started_at === null ? null : toIso(row.started_at),
            endedAt: row.ended_at === null ? null : toIso(row.ended_at),
          },
          exitCode: row.exit_code,
          errorCode: row.error_code,
        };
      },
      output: (stepId, offset, limit) => deps.results.page(stepId, offset, limit),
    },
    shellJobs: {
      list(sessionId, cursor) {
        const rows = readJobRows(deps.db, sessionId).map((r) =>
          jobView(r, deps.jobs.live(r.id)?.ring.bytes),
        );
        return pageOf(rows, cursor, 100);
      },
      kill(jobId) {
        const changeSeq = deps.jobs.kill(jobId);
        return { value: { ok: true }, changeSeq };
      },
      async *output(jobId, after, signal) {
        deps.jobs.get(jobId);
        let offset = after;
        for (;;) {
          const page = deps.jobs.read(jobId, offset, CHUNK);
          if (page.text !== '') {
            yield { kind: 'chunk', offset: page.offset, text: page.text };
            offset = page.nextOffset;
            continue;
          }
          const changed = await deps.jobs.waitForChange(jobId, signal);
          if (signal.aborted) return;
          if (changed) continue;
          const tail = deps.jobs.read(jobId, offset, CHUNK);
          if (tail.text !== '') {
            offset = tail.nextOffset;
            yield { kind: 'chunk', offset: tail.offset, text: tail.text };
            continue;
          }
          const row = deps.jobs.get(jobId);
          const live = deps.jobs.live(jobId)?.exit;
          yield {
            kind: 'exited',
            exitCode: live ? live.exitCode : row.exit_code,
            status: live ? live.status : row.status,
          };
          return;
        }
      },
    },
  };
}
