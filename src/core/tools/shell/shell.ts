import * as z from 'zod';
import type { ToolClass } from '@koda/contracts/entities/tool';
import { KodaError } from '../../kernel';
import type { SecretRedactor } from '../../secrets';
import { JOB_LIFETIME_MS, MAX_JOB_LIFETIME_MS, type JobManager } from '../jobs/jobs';
import type { ToolGuardrails } from '../ports';
import { GROUP_TIMEOUTS, defineTool, type ToolCtx } from '../registry/spec';
import { MAX_STORED_BYTES, stripAnsi } from '../truncate/truncate';

/**
 * `shell` (L08 §5.10 "Shell"): `/bin/bash -c` through the Workspace (P's spawner, own process
 * group, sandbox), merged output, stdin from `/dev/null` unless given, the L03 §5.5 environment
 * plus the four shell variables. Foreground calls are in the process set (§4.1); `background`
 * starts a job that outlives the run.
 */

export interface ShellDeps {
  guardrails: Pick<ToolGuardrails, 'shellClasses'>;
  jobs: JobManager;
  redactor: SecretRedactor;
  /** L03 §5.5 `agent-shell` row; throws `env.secret_name` for a secret-looking user variable. */
  childEnv(
    ctx: ToolCtx,
    userVars: Readonly<Record<string, string>>,
    given?: Readonly<Record<string, string>>,
  ): Record<string, string>;
  /** What a person declared for the shell of this run on this machine (L24b §5.5). */
  given?(runId: string): Readonly<Record<string, string>>;
  /** `/bin/bash`, or `/bin/sh` where bash is absent; `pwsh` or `powershell.exe` on Windows. */
  shellPath: string;
  /** The flags before the command line: `-c` (default), on Windows `-NoProfile -NonInteractive -Command`. */
  shellArgs?: readonly string[];
}

export const SHELL_TERM = 'xterm-256color';

const ShellInput = z
  .object({
    command: z.string().min(1).max(65_536),
    cwd: z.string().min(1).max(4096).optional(),
    timeout_ms: z.number().int().min(1).max(MAX_JOB_LIFETIME_MS).optional(),
    background: z.boolean().default(false),
    tty: z.boolean().default(false),
    stdin: z.string().max(1_048_576).optional(),
    env: z
      .record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/), z.string().max(4096))
      .optional(),
  })
  .strict()
  .refine(
    (value) =>
      value.background ||
      value.timeout_ms === undefined ||
      value.timeout_ms <= GROUP_TIMEOUTS.shell.maxMs,
    { path: ['timeout_ms'] },
  );
type Input = z.infer<typeof ShellInput>;

export interface ShellOutput {
  exit_code: number | null;
  output: string;
  duration_ms: number;
  timed_out: boolean;
  job_id?: string;
  /** Hosts the egress proxy refused for this command (L09 §5.11; P2). */
  blocked_hosts?: string[];
}

async function prepare(deps: ShellDeps, input: Input, ctx: ToolCtx) {
  const given = deps.given?.(ctx.runId) ?? {};
  const env = deps.childEnv(ctx, input.env ?? {}, given);
  const cwd = (await ctx.scope.resolvePath(input.cwd ?? '.', 'read')).real;
  const sandbox = ctx.scope.workspace.capabilities.sandbox;
  if (sandbox === 'unavailable') {
    throw new KodaError('guardrail.denied', { params: { reason: 'sandbox_unavailable' } });
  }
  const flags = deps.shellArgs ?? ['-c'];
  return {
    env,
    // Their names are of nobody's list. `childEnv` has checked them.
    envKeys: [...Object.keys(input.env ?? {}), ...Object.keys(given)].filter((name) => name in env),
    cwd,
    sandboxed: sandbox === 'active',
    argv: ctx.scope.shell?.argv(input.command) ?? [deps.shellPath, ...flags, input.command],
  };
}

async function foreground(deps: ShellDeps, input: Input, ctx: ToolCtx) {
  const { env, envKeys, cwd, sandboxed, argv } = await prepare(deps, input, ctx);
  const started = ctx.clock.now();
  const opts = {
    cwd,
    env,
    shellEnvKeys: envKeys,
    timeoutMs: 0,
    signal: ctx.signal,
    sandboxed,
    owner: 'tool' as const,
    runId: ctx.runId,
    stepId: ctx.stepId,
    ...(input.stdin !== undefined ? { stdin: new TextEncoder().encode(input.stdin) } : {}),
  };
  const ws = ctx.scope.workspace;
  const proc = input.tty
    ? await ws.spawn(argv, { ...opts, pty: { cols: 120, rows: 40, term: SHELL_TERM } })
    : await ws.exec(argv[0] ?? deps.shellPath, argv.slice(1), opts);
  // Output that reaches the model before a failure, timeout or cancel is marked the same way as a
  // result (L08 §5.5, AC 24; adv-m3 tools #5): unsandboxed, or the network was reached.
  ctx.markUntrusted?.(() =>
    !sandboxed || proc.egress?.connected() === true ? { source: 'shell', origin: null } : null,
  );
  const decoder = new TextDecoder();
  let output = '';
  for await (const chunk of proc.output) {
    const text = decoder.decode(chunk, { stream: true });
    if (output.length < MAX_STORED_BYTES) output += text;
    ctx.emitOutput(text);
  }
  output += decoder.decode();
  const resultCode = await proc.exited;
  // A shell trap can return zero during group termination.
  const exitCode = ctx.signal.aborted ? null : resultCode.exitCode;
  const clean = stripAnsi(output);
  const blocked = [...(proc.egress?.blockedHosts() ?? [])];
  const result: ShellOutput = {
    exit_code: exitCode,
    output: clean,
    duration_ms: ctx.clock.now() - started,
    timed_out: ctx.signal.aborted && ctx.signal.reason === 'timeout',
    ...(blocked.length > 0 ? { blocked_hosts: blocked } : {}),
  };
  const blockedLine = blocked.length > 0 ? `\n[blocked hosts: ${blocked.join(', ')}]` : '';
  // Untrusted when unsandboxed, or when the sandboxed command reached the network (AC 24, P2).
  const untrusted = !sandboxed || proc.egress?.connected() === true;
  return {
    output: result,
    text: `${clean}${clean.endsWith('\n') || clean === '' ? '' : '\n'}[exit code: ${exitCode ?? 'none'}]${blockedLine}`,
    exitCode,
    ...(untrusted ? { untrusted: { source: 'shell', origin: null } } : {}),
  };
}

async function background(deps: ShellDeps, input: Input, ctx: ToolCtx) {
  const { env, envKeys, cwd, sandboxed, argv } = await prepare(deps, input, ctx);
  const jobId = await deps.jobs.start({
    sessionId: ctx.sessionId,
    agentId: ctx.agentId,
    runId: ctx.runId,
    stepId: ctx.stepId,
    workspace: ctx.scope.workspace,
    argv,
    command: deps.redactor.redact(input.command).text,
    cwd,
    env,
    envKeys,
    sandboxed,
    pty: input.tty,
    untrusted: !sandboxed,
    lifetimeMs: input.timeout_ms ?? JOB_LIFETIME_MS,
  });
  const result: ShellOutput = {
    exit_code: null,
    output: '',
    duration_ms: 0,
    timed_out: false,
    job_id: jobId,
  };
  return {
    output: result,
    text: `Started background job ${jobId}. Use job_output to read its output and job_kill to stop it.`,
  };
}

export function shellTool(deps: ShellDeps) {
  return defineTool<Input, ShellOutput>({
    name: 'shell',
    group: 'shell',
    origin: 'native',
    description:
      'Run a shell command (bash -c) in the working directory. Output is stdout and stderr merged; stdin is empty unless given. Temporary files go to $TMPDIR, also with mktemp (mktemp "$TMPDIR/x.XXXXXX"). Set background: true for long-running processes (dev servers, watchers) and read them with job_output. timeout_ms limits foreground execution (120 s by default, 600 s maximum) or background lifetime (8 h by default, 24 h maximum).',
    input: ShellInput,
    classes: (input, { scope }) =>
      Promise.resolve(deps.guardrails.shellClasses(input.command, scope.shell?.platform)),
    listedClasses: ['read', 'execute', 'network', 'write'] as readonly ToolClass[],
    taints: false,
    timeout: GROUP_TIMEOUTS.shell,
    requestedTimeoutMs: (input) => (input.background ? undefined : input.timeout_ms),
    maxResultTokens: 8_000,
    concurrency: 'serial',
    deferred: false,
    processSet: true,
    view: {
      kind: 'run',
      labelKey: 'tool.label.ran',
      activityKey: 'tool.activity.running',
      // prepareCall applies the display limit after redacting the entire line.
      target: (input) => input.command,
    },
    available: () => true,
    execute: (input, ctx) =>
      input.background ? background(deps, input, ctx) : foreground(deps, input, ctx),
  });
}
