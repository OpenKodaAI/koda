import * as z from 'zod';
import { decode, signedOut, usageLimit } from './events';
import { lines } from './lines';
import type { Channel, Protocol } from './protocol';
import { record } from './usage';

export function claude(c: Channel, id: string): Protocol {
  const write = (msg: unknown) => c.proc.write(Buffer.from(JSON.stringify(msg) + '\n'));
  const writes = new Map<string, string>();
  let refusal: ReturnType<typeof usageLimit> | undefined;
  function assistantFailure(error: unknown): typeof refusal {
    if (error === 'authentication_failed') return signedOut();
    if (error === 'rate_limit')
      return refusal?.error.code === 'provider.usage_limit' ? refusal : usageLimit();
    return undefined;
  }
  function observe(f: Record<string, unknown>) {
    if (f.agent_id != null || f.parent_tool_use_id != null) return;
    if (f.type === 'rate_limit_event' && refusal?.error.code !== 'provider.cli_signed_out') {
      const info = record.parse(f.rate_limit_info);
      refusal = info.status === 'rejected' ? usageLimit(info.resetsAt) : undefined;
    }
    if (f.type === 'assistant') refusal = assistantFailure(f.error);
  }
  function accept(frame: unknown) {
    for (const event of decode('claude-cli', frame)) {
      c.emit(event);
      if (
        event.type === 'tool.requested' &&
        ['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(event.tool)
      ) {
        const input = record.parse(event.input);
        const path = input.file_path ?? input.notebook_path;
        if (typeof path === 'string' && writes.size < 4096) writes.set(event.callId, path);
      }
      if (event.type === 'tool.finished') {
        const path = writes.get(event.callId);
        writes.delete(event.callId);
        if (path && event.status === 'ok') c.emit({ type: 'file.changed', path, diffRef: null });
      }
    }
  }
  function finish(f: Record<string, unknown>) {
    if (c.oneShot)
      c.emit({ type: 'text.delta', blockId: 'text', text: z.string().parse(f.result) });
    writes.clear();
    c.report(f);
    if (
      refusal &&
      f.is_error === true &&
      (f.subtype === 'success' || f.subtype === 'error_during_execution')
    )
      c.emit(refusal);
    refusal = undefined;
    c.complete(f.is_error ? 'error' : f.subtype === 'error_max_turns' ? 'max-steps' : 'end');
  }
  async function read() {
    for await (const line of lines(c.proc.output)) {
      const f = record.parse(JSON.parse(line));
      if (!c.oneShot && f.session_id !== undefined && f.session_id !== id) return c.fail();
      if (f.type === 'result') finish(f);
      else {
        observe(f);
        accept(f);
      }
    }
  }
  void read().catch(c.fail);
  async function send(content: string) {
    refusal = undefined;
    if (c.oneShot) {
      c.proc.write(Buffer.from(content));
      c.proc.endInput();
      return;
    }
    write({ type: 'user', message: { role: 'user', content } });
  }
  return {
    id,
    send,
    steer: send,
    compact: () => send('/compact'),
    async interrupt() {
      write({
        type: 'control_request',
        request_id: c.deps.uuid(),
        request: { subtype: 'interrupt' },
      });
    },
    async close() {
      c.proc.endInput();
    },
  };
}
