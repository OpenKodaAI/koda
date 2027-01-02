import * as z from 'zod';
import type { RuntimeEvent } from '@koda/contracts/entities/runtime';
import { ToolClassSchema } from '@koda/contracts/entities/tool';
import { createKernelMeta } from '../../db';
import { canonicalJson, stripAnsi, toolDigest } from '../../tools';
import type { Attempt, CliHost } from './host';
import { key, pending, save, startedRow, type Outcome, type Pending } from './tool-rows';

export { recoverNotifications } from './tool-rows';

type ToolEvent = Extract<RuntimeEvent, { callId: string }>;
type Open = { row: Pending; output: string; bytes: number; bridged: boolean };
/** The row shows the start of what a tool printed. A long build may print without an end. */
const KEPT = 64 * 1024;
/** Koda's own tools, as every runtime names them (L05 §3.2). Koda writes their rows itself. */
const BRIDGED = /^mcp__koda__/;

/** Permission callbacks can arrive after item/started. Keep only digests until ownership is known. */
export function notifications(host: CliHost, a: Attempt, sessionId: string, agentId: string) {
  const { ctx, deps } = host;
  const meta = createKernelMeta(ctx);
  const inflight = new Map<string, Open>();
  const clean = (text: string) => deps.context.redactor.redact(stripAnsi(text)).text;
  function publish(id: string, status?: Outcome, message = '') {
    const current = inflight.get(id);
    if (!current) return false;
    const mediated = deps.runtimes.hasMediated(a.runId, id);
    // A call that Koda ran has Koda's row. Without one it never arrived, and only its failure is news.
    const ours = mediated || (current.bridged && status !== 'error' && status !== 'denied');
    const output = clean(message || current.output);
    const bytes = message ? Buffer.byteLength(output) : current.bytes;
    const result = save(host, current.row, ours, { status, output, bytes });
    inflight.delete(id);
    return result;
  }
  function accept(e: ToolEvent) {
    const id = e.callId;
    if (deps.runtimes.hasMediated(a.runId, id)) {
      publish(id);
      return;
    }
    let current = inflight.get(id);
    if (!current) {
      const row = pending.parse({
        stepId: ctx.ids.next('stp'),
        runId: a.runId,
        sessionId,
        agentId,
        messageId: a.messageId,
        providerCallId: toolDigest(canonicalJson([a.runId, id])),
        toolName: 'runtime.tool',
        argsDigest: toolDigest('{}'),
        classes: ['execute', 'write', 'network'],
        started: false,
        at: ctx.clock.now(),
      });
      current = { row, output: '', bytes: 0, bridged: false };
      inflight.set(id, current);
    }
    const p = current.row;
    if (e.type === 'tool.finished') {
      if (e.status !== 'denied') p.started = true;
      publish(id, e.status, e.message);
      return;
    }
    if (e.type === 'tool.requested') {
      const { view } = e;
      const name = view?.name ?? e.tool;
      current.bridged = BRIDGED.test(name);
      p.toolName = clean(name).slice(0, 128) || 'runtime.tool';
      p.viewKind = view?.kind ?? 'tool';
      p.target = view?.target ? clean(view.target).slice(0, 512) || null : null;
      p.classes = z.array(ToolClassSchema).parse(e.riskClasses);
      p.argsDigest = toolDigest(canonicalJson(e.input ?? {}));
    } else {
      p.started = true;
      if (e.type === 'tool.output') {
        const first = current.bytes === 0;
        current.bytes += Buffer.byteLength(e.chunk);
        if (current.output.length < KEPT)
          current.output += e.chunk.slice(0, KEPT - current.output.length);
        if (!first) return;
      }
    }
    if (!p.started || current.bridged) return;
    // What the agent said before the call stands before its row.
    a.release?.();
    ctx.db.writeDurable((tx) => {
      meta.set(tx, key(p), p);
      const row = startedRow(p);
      if (row) ctx.work.row(tx, p.messageId, row, { create: true });
    });
  }
  return {
    accept,
    drain() {
      let unknown = false;
      for (const id of inflight.keys()) if (publish(id)) unknown = true;
      return unknown;
    },
  };
}
