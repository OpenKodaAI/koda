import type { ProcessSpawner } from '../../processes';
import * as z from 'zod';
import { KodaError, type Clock } from '../../kernel';
import type { Command } from './ports';

const maxBytes = 65536;
/** An agent that knows many models lists them all in one answer. */
const maxExchange = 2_097_152;
/** A sign-in with Google, which its terms allow in its own program only (L05 §5.11). */
export const isGoogle = ({ id, name = '' }: { id: string; name?: string | undefined }) =>
  /google|oauth-personal/i.test(id + ' ' + name);
export class ProbeProcesses {
  private closed = false;
  private readonly active = new Set<() => void>();
  constructor(
    private readonly clock: Clock,
    private readonly spawner: ProcessSpawner,
    readonly uuid: () => string,
    /** A port that a program of a host listens on, on this computer. */
    readonly reach?: (port: number) => Promise<{ port: number; close(): Promise<void> }>,
  ) {}
  close() {
    this.closed = true;
    for (const stop of this.active) stop();
  }
  async bounded<T>(ms: number, work: () => Promise<T>) {
    if (this.closed) throw new KodaError('runtime.killed');
    let stop = () => {};
    const timeout = new Promise<never>((_, reject) => {
      stop = () => reject(new KodaError('runtime.start_timeout'));
    });
    this.active.add(stop);
    const cancel = this.clock.setTimer(ms, stop);
    try {
      return await Promise.race([work(), timeout]);
    } finally {
      cancel();
      this.active.delete(stop);
    }
  }
  async run(
    { argv: [command, ...args], cwd, env, runtimeEnvKeys, timeoutMs }: Command,
    exchange?: (line: string, send: (input: unknown) => void) => boolean | Promise<void>,
  ) {
    if (this.closed) throw new KodaError('runtime.killed');
    const child = await this.spawner.spawn({
      owner: 'runtime',
      ...(runtimeEnvKeys ? { runtimeEnvKeys } : {}),
      runId: null,
      stepId: null,
      command,
      args,
      cwd,
      env,
      sandboxed: false,
    });
    const { stdin, stdout: output } = child;
    child.stderr?.resume();
    if (this.closed || !stdin || !output) {
      child.kill('SIGKILL');
      await child.exited;
      throw new KodaError('runtime.protocol_error');
    }
    const send = (input: unknown) => stdin.write(JSON.stringify(input) + '\n');
    const result = new Promise<{ stdout: string; code: number }>((resolve, reject) => {
      let stdout = '',
        bytes = 0,
        connecting = false;
      const fail = () => reject(new KodaError('runtime.protocol_error'));
      output.on('error', fail);
      stdin.on('error', fail);
      output.setEncoding('utf8');
      output.on('data', (chunk: string) => {
        bytes += Buffer.byteLength(chunk);
        if (bytes > (exchange ? maxExchange : maxBytes)) return fail();
        if (connecting) return;
        stdout += chunk;
        if (!exchange) return;
        try {
          let end = stdout.indexOf('\n');
          while (end >= 0) {
            const line = stdout.slice(0, end);
            stdout = stdout.slice(end + 1);
            const done = exchange(line, send);
            if (done) {
              connecting = true;
              const complete = () => resolve({ stdout: '', code: 0 });
              if (done === true) complete();
              else void done.then(complete, fail);
              return;
            }
            end = stdout.indexOf('\n');
          }
        } catch (error) {
          if (error instanceof KodaError) reject(error);
          else fail();
        }
      });
      void child.exited.then(({ exitCode: code }) => {
        if (exchange || code === null) fail();
        else resolve({ stdout, code });
      }, fail);
      if (exchange) void exchange('', send);
      else stdin.end();
    });
    try {
      return await this.bounded(timeoutMs ?? (exchange ? 15000 : 5000), () => result);
    } finally {
      child.kill('SIGKILL');
      await child.exited;
    }
  }
  async rpc(command: Command, codex: boolean, quota = false) {
    const responses: unknown[] = [];
    const calls = codex
      ? [
          ['initialize', { clientInfo: { name: 'koda', version: '1' } }],
          ['account/read', { refreshToken: false }],
          [quota ? 'account/rateLimits/read' : 'model/list', {}],
        ]
      : [
          ['initialize', { protocolVersion: 1, clientCapabilities: { auth: { terminal: true } } }],
          ['session/new', { cwd: command.cwd, mcpServers: [] }],
        ];
    let sent = 0;
    await this.run(command, (line, send) => {
      if (sent > 0) {
        const reply = z
          .object({
            id: z.int().optional(),
            result: z.unknown().optional(),
            error: z.object({ code: z.int() }).optional(),
          })
          .parse(JSON.parse(line));
        if (reply.id === undefined) return false;
        if (reply.id !== sent) throw new KodaError('runtime.protocol_error');
        if (reply.error) {
          if (!codex && sent === 2 && reply.error.code === -32000) return true;
          throw new KodaError('runtime.protocol_error');
        }
        if (!codex && sent === 1) {
          const parsed = z
            .object({
              protocolVersion: z.literal(1),
              authMethods: z
                .array(z.object({ id: z.string(), name: z.string().optional() }))
                .default([]),
            })
            .parse(reply.result);
          if (
            !command.env.GEMINI_API_KEY &&
            !command.googleSignIn &&
            parsed.authMethods.some(isGoogle)
          )
            throw new KodaError('runtime.blocked_by_policy');
        }
        responses.push(reply.result);
        if (sent === calls.length) return true;
        if (codex && sent === 1) send({ method: 'initialized' });
        if (
          codex &&
          sent === 2 &&
          z.object({ account: z.unknown() }).parse(reply.result).account === null
        )
          return true;
      }
      const [method, params] = calls[sent++] ?? [];
      send({ ...(codex ? {} : { jsonrpc: '2.0' }), id: sent, method, params });
      return false;
    });
    return responses;
  }
}
