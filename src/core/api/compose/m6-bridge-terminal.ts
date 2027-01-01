import * as z from 'zod';
import { shellQuote } from '../../sandbox';
import type { Kernel } from './types';
import type { M6BridgeDeps } from './m6-bridge';
import { blocked } from './m6-bridge-access';
import type { TurnScope } from './m6-bridge-actions';

const value = z
  .string()
  .max(65536)
  .refine((v) => !v.includes('\0'));
const command = z.object({
  command: value.refine((v) => !!v),
  args: z.array(value).max(4096).default([]),
  cwd: z.string().min(1).max(4096).nullish(),
  env: z
    .array(z.object({ name: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/), value }))
    .max(256)
    .default([]),
  outputByteLimit: z.int().nonnegative().nullish(),
});
const target = z.object({ terminalId: z.string().min(1).max(128) });
const page = 32_000;
function quoteWindows(arg: string) {
  // PowerShell treats typographic quotation marks as delimiters too.
  if (/[\u2018-\u201b\u201c-\u201f]/u.test(arg)) throw blocked();
  return "'" + arg.replaceAll("'", "''") + "'";
}
export function commandLine(argv: string[], windows: boolean) {
  return (windows ? '& ' : '') + argv.map(windows ? quoteWindows : shellQuote).join(' ');
}
type Execute = (
  name: string,
  args: object,
  signal: AbortSignal,
  stepId?: string,
) => Promise<string>;
const footer = /\n\[next_offset: \d+; (?:running|exited, exit code (?:none|-?\d+))\]$/;
const wrapped =
  /^(<untrusted_content id="([a-f0-9]{16})" source="shell">\n)([\s\S]*)(\n<\/untrusted_content id="\2">)$/;
function bounded(text: string, limit: number) {
  const bytes = Buffer.from(text);
  let first = Math.max(0, bytes.byteLength - limit);
  while (first < bytes.length && ((bytes[first] ?? 0) & 0xc0) === 0x80) first++;
  return { output: bytes.subarray(first).toString(), truncated: first > 0 };
}
/** Preserve the pipeline's complete trust boundary, even at very small ACP output limits. */
export function terminalOutput(result: string, limit: number) {
  const envelope = wrapped.exec(result);
  if (!envelope) {
    if (result.startsWith('<untrusted_content')) throw blocked();
    return bounded(result.replace(footer, ''), limit);
  }
  const [, head, , body, tail] = envelope;
  if (!head || body === undefined || !tail) throw blocked();
  const left = limit - Buffer.byteLength(head + tail);
  if (left < 0) return { output: '', truncated: true };
  const reduced = bounded(body.replace(footer, ''), left);
  return { ...reduced, output: head + reduced.output + tail };
}
export function runtimeTerminals(k: Kernel, d: M6BridgeDeps, scope: TurnScope, execute: Execute) {
  const { start } = scope;
  const { jobs } = d.m3.tools;
  const terminals = new Map<string, number>();
  const created = k.db.conn
    .prepare('select id from shell_jobs where step_id=? and session_id=?')
    .pluck();
  async function create(input: unknown, signal: AbortSignal) {
    const req = command.parse(input);
    const stepId = k.ids.next('stp');
    const line = commandLine([req.command, ...req.args], start.workspace.platform === 'win32');
    const env = Object.fromEntries(req.env.map((x) => [x.name, x.value]));
    if (Object.keys(env).length !== req.env.length) throw blocked();
    try {
      await execute(
        'shell',
        { command: line, background: true, cwd: req.cwd ?? start.cwd, env },
        signal,
        stepId,
      );
      const terminalId = z.string().parse(created.get(stepId, start.sessionId));
      terminals.set(terminalId, req.outputByteLimit ?? page);
      return { terminalId };
    } catch (error) {
      const orphan = created.get(stepId, start.sessionId);
      if (typeof orphan === 'string') jobs.kill(orphan, start.sessionId);
      throw error;
    }
  }
  function exitStatus(id: string) {
    const row = jobs.get(id);
    const exit = jobs.live(id)?.exit;
    if (!exit && row.status === 'running') return null;
    return { exitCode: exit?.exitCode ?? row.exit_code, signal: null };
  }
  function assertHeld(id: string, signal: AbortSignal) {
    if (signal.aborted || !scope.active() || !terminals.has(id)) throw blocked();
  }
  async function waitForExit(id: string, signal: AbortSignal) {
    while (!exitStatus(id)) {
      const pageRead = new AbortController();
      try {
        if (!(await jobs.waitForChange(id, AbortSignal.any([signal, pageRead.signal]))))
          throw blocked();
      } finally {
        pageRead.abort();
      }
      assertHeld(id, signal);
    }
    return exitStatus(id);
  }
  async function output(id: string, limit: number, wait: boolean, signal: AbortSignal) {
    const bytes = jobs.live(id)?.ring.bytes ?? jobs.get(id).output_bytes;
    const since = Math.max(0, bytes - page);
    const result = await execute('job_output', { job_id: id, since_offset: since }, signal);
    // A concurrent release can retire an otherwise valid id while approval or I/O is pending.
    assertHeld(id, signal);
    if (wait) return waitForExit(id, signal);
    const out = terminalOutput(result, limit);
    return { ...out, truncated: out.truncated || since > 0, exitStatus: exitStatus(id) };
  }
  async function invoke(method: string, input: unknown, signal: AbortSignal) {
    if (method === 'terminal/create') return create(input, signal);
    const { terminalId: id } = target.parse(input);
    const limit = terminals.get(id);
    if (limit === undefined) throw blocked();
    const params = { job_id: id };
    if (method === 'terminal/release' || method === 'terminal/kill') {
      if (!exitStatus(id)) await execute('job_kill', params, signal);
      if (method === 'terminal/release') terminals.delete(id);
      return {};
    }
    if (method !== 'terminal/output' && method !== 'terminal/wait_for_exit') throw blocked();
    return output(id, limit, method === 'terminal/wait_for_exit', signal);
  }
  return {
    invoke,
    async close() {
      for (const id of terminals.keys()) if (!exitStatus(id)) jobs.kill(id, start.sessionId);
      terminals.clear();
    },
  };
}
