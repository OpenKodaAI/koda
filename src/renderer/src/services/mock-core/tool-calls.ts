import type { DecisionAuditRow } from '@koda/contracts/entities/guardrails';
import type {
  ShellJobView,
  ToolCallView,
  ToolDefinitionDetail,
  ToolClass,
} from '@koda/contracts/entities/tool';
import type { StepView } from '@koda/contracts/entities/session';
import { catalogue } from './catalogue';
import { fail, type MockKernel } from './kernel';
import { toolTarget } from './simulator/playback';
import { StreamQueue } from './simulator/stream-queue';

const encoder = new TextEncoder();
const JOB_LIFETIME_MS = 8 * 60 * 60_000;

export function outputPage(text: string, offset: number, limit: number) {
  const bytes = encoder.encode(text);
  const part = bytes.subarray(offset, offset + limit);
  const next = offset + part.byteLength;
  return {
    text: new TextDecoder().decode(part),
    totalBytes: bytes.byteLength,
    nextOffset: next < bytes.byteLength ? next : null,
  };
}

interface Shell {
  view: ShellJobView;
  output: string;
  finished: Set<() => void>;
  expiryTimer: unknown;
}

export class MockTools {
  readonly definitions = new Map(catalogue.map((row) => [row.name, row]));
  readonly jobs = new Map<string, Shell>();
  private readonly calls = new Map<string, ToolCallView>();
  private readonly outputs = new Map<string, string>();

  constructor(private readonly kernel: MockKernel) {}

  definition(name: string): ToolDefinitionDetail {
    const tool = this.definitions.get(name);
    if (!tool) fail('tool.not_found', name);
    return tool;
  }

  classes(name: string): ToolClass[] {
    return (
      this.definitions.get(name)?.effectiveClasses ?? (name === 'fixture_send' ? ['send'] : [])
    );
  }

  requested(
    row: DecisionAuditRow,
    sessionId: ToolCallView['sessionId'],
    args: Record<string, unknown>,
  ) {
    const { stepId, runId, toolName, classes, decision, approvalId, at } = row;
    if (!stepId) return;
    const target = toolTarget(args)?.slice(0, 512) ?? null;
    // A script can carry arbitrary payloads. Keep only the same display target as the work row.
    const visible = Object.fromEntries(
      Object.entries(args).filter(
        ([key, value]) =>
          ['path', 'command', 'url', 'query', 'to'].includes(key) && value === target,
      ),
    );
    this.calls.set(stepId, {
      stepId,
      runId,
      sessionId,
      toolName,
      args: visible,
      classes,
      decision,
      approvalId,
      target,
      executor: 'koda',
      status: 'pending',
      decisionReason: row.reasonCodes[0] ?? null,
      resolution: null,
      preview: null,
      truncated: false,
      resultBytes: null,
      timings: { requestedAt: at, startedAt: null, endedAt: null },
      exitCode: null,
      errorCode: null,
    });
  }

  update(step: StepView, output?: string) {
    const call = this.calls.get(step.id);
    if (!call) return;
    call.status = step.status;
    call.errorCode = step.errorCode;
    call.timings.endedAt = step.endedAt;
    if (step.status === 'running') call.timings.startedAt = this.kernel.iso();
    if (step.status === 'done') {
      const text =
        output ?? this.outputs.get(step.id) ?? `${call.toolName}: ${call.target ?? 'ok'}`;
      this.outputs.set(step.id, text);
      call.preview = text.slice(0, 2_000);
      call.resultBytes = encoder.encode(text).byteLength;
      call.truncated = text.length > 2_000;
    }
  }

  call(id: string) {
    const row = this.calls.get(id);
    if (!row) fail('tool.call_not_found', id);
    return row;
  }

  output(id: string) {
    this.call(id);
    return this.outputs.get(id) ?? '';
  }

  shell(stepId: StepView['id'], command: string, background: boolean, timeout: unknown) {
    const limit = background ? 24 * 3_600_000 : 600_000;
    if (
      timeout !== undefined &&
      (typeof timeout !== 'number' || !Number.isInteger(timeout) || timeout < 1 || timeout > limit)
    )
      return undefined;
    const call = this.call(stepId);
    const output = `$ ${command}\n`;
    if (!background) {
      this.outputs.set(stepId, output);
      call.exitCode = 0;
      return output;
    }
    const id = this.kernel.newId('shj');
    const lifetime = timeout ?? JOB_LIFETIME_MS;
    const started = this.kernel.now();
    const view: ShellJobView = {
      id,
      sessionId: call.sessionId,
      stepId,
      command: command.slice(0, 4_096),
      cwd: '/home/you/Koda',
      status: 'running',
      exitCode: null,
      startedAt: new Date(started).toISOString(),
      endedAt: null,
      expiresAt: new Date(started + lifetime).toISOString(),
      outputBytes: encoder.encode(output).byteLength,
    };
    const expiryTimer = this.kernel.timers.setTimeout(() => this.kill(id), lifetime);
    this.jobs.set(id, { view, output, finished: new Set(), expiryTimer });
    this.outputs.set(stepId, `Started background job ${id}.`);
    this.kernel.change('jobs', call.sessionId);
    return output;
  }

  /** A job that a fixture conversation started before the app was opened. */
  seedJob(view: ShellJobView, output: string) {
    this.jobs.set(view.id, { view, output, finished: new Set(), expiryTimer: undefined });
  }

  private job(id: string) {
    const job = this.jobs.get(id);
    if (!job) fail('tool.job_not_found', id);
    return job;
  }

  killJobs(sessions: ReadonlySet<string> | 'all') {
    for (const { view } of this.jobs.values()) {
      if (sessions === 'all' || sessions.has(view.sessionId)) this.kill(view.id);
    }
  }

  kill(id: string) {
    const { view, finished, expiryTimer } = this.job(id);
    if (view.status === 'running') {
      this.kernel.timers.clearTimeout(expiryTimer);
      view.status = 'killed';
      view.endedAt = this.kernel.iso();
      for (const wake of finished) wake();
      this.kernel.change('jobs', view.sessionId);
    }
  }

  async *watch(id: string, after: number, signal?: AbortSignal) {
    const job = this.job(id);
    const { text } = outputPage(job.output, after, 65_536);
    if (text) yield { kind: 'chunk', offset: after, text };
    if (job.view.status === 'running') {
      const queue = new StreamQueue<boolean>(this.kernel.timers, signal);
      const wake = () => queue.push(true);
      job.finished.add(wake);
      try {
        while (job.view.status === 'running' && !signal?.aborted) await queue.next(0);
      } finally {
        job.finished.delete(wake);
      }
    }
    if (!signal?.aborted)
      yield { kind: 'exited', exitCode: job.view.exitCode, status: job.view.status };
  }
}
