import { posix, win32 } from 'node:path';
import type { Workspace } from '../../workspace';
import { KodaError } from '../../kernel';
import { buildChildEnv, gitEnv, GIT_HARDENING_ARGS } from '../../secrets';
import type { GitAuthorization, GitInvocation, KnowledgeGitDeps } from '../ports';
import { diagnosticTail, gitFailure } from './failures';
import { fixed } from './fixed';

type ProjectTarget =
  | { hostId?: undefined; workspace: KnowledgeGitDeps['workspace'] }
  | {
      hostId: string;
      workspace: Pick<
        Workspace,
        'target' | 'platform' | 'exec' | 'lstat' | 'realpath' | 'readNames' | 'readFile'
      >;
      /** The setting of the host now. Only a transfer over SSH gets the agent (L20 §5.1). */
      forwardAgent?(): boolean;
    };
export type ProjectGitDeps = ProjectTarget &
  Pick<KnowledgeGitDeps, 'env'> & {
    authorize(input: {
      url: string;
      accountId?: string;
      repoId?: string;
      recheck(): Promise<void>;
      direction: 'clone' | 'fetch' | 'push';
      signal: AbortSignal;
    }): Promise<GitAuthorization>;
  };
export function workspacePaths(workspace: Pick<Workspace, 'platform'>) {
  return workspace.platform === 'win32' ? win32 : posix;
}

export function assertBinding(d: {
  workspace: Pick<Workspace, 'target'>;
  hostId?: string | undefined;
}) {
  const target = d.workspace.target;
  if (target.kind === 'local' ? d.hostId !== undefined : !d.hostId || target.hostId !== d.hostId)
    throw new KodaError('code.path_denied', { params: { reason: 'host' } });
}

export function checkTarget(d: ProjectGitDeps, i: GitInvocation) {
  assertBinding(d);
  if (d.hostId === undefined) return;
  // The key is on this computer, and it never goes to a host.
  if (i.identity && i.identity.signing.kind !== 'none') throw new KodaError('git.signing_failed');
}

export interface Execution {
  overrides?: readonly string[];
  protocol?: 'https' | 'ssh';
  sandboxed?: boolean;
  primary?: boolean;
  lfsContent?: boolean;
  /** Reads the settings of the whole computer, which no other call does (R5111). */
  machine?: boolean;
  /** The secret of an inline helper (R4774). It never goes to a command that runs a hook. */
  credentialEnv?: Readonly<Record<string, string>> | undefined;
  exit?: readonly number[];
}
function environment(
  d: ProjectGitDeps,
  i: GitInvocation,
  { protocol, primary, lfsContent, machine, sandboxed, credentialEnv }: Execution,
) {
  const { workspace } = d;
  const env: ProjectGitDeps['env'] = d.hostId === undefined ? d.env : {};
  const signing = primary && i.argv[0] === 'commit' ? i.identity?.signing.kind : undefined;
  const ssh = protocol === 'ssh';
  const set: Record<string, string> = {
    ...gitEnv(ssh),
    GIT_OPTIONAL_LOCKS: '0',
    GIT_NO_LAZY_FETCH: '1',
    GIT_ALLOW_PROTOCOL: protocol ?? '',
    GIT_CEILING_DIRECTORIES: workspacePaths(workspace).dirname(i.cwd),
    ...(lfsContent ? {} : { GIT_LFS_SKIP_SMUDGE: '1' }),
  };
  if (machine) {
    delete set.GIT_CONFIG_NOSYSTEM;
    if (env.GIT_CONFIG_SYSTEM) set.GIT_CONFIG_SYSTEM = env.GIT_CONFIG_SYSTEM;
  }
  if ((ssh || signing === 'ssh') && env.SSH_AUTH_SOCK) set.SSH_AUTH_SOCK = env.SSH_AUTH_SOCK;
  if (signing === 'gpg') {
    for (const key of ['GNUPGHOME', 'GPG_TTY']) if (env[key]) set[key] = env[key];
  }
  if (primary && i.indexFile) set.GIT_INDEX_FILE = i.indexFile;
  if (primary && i.identity) {
    for (const role of ['AUTHOR', 'COMMITTER']) {
      set['GIT_' + role + '_NAME'] = i.identity.authorName;
      set['GIT_' + role + '_EMAIL'] = i.identity.authorEmail;
    }
  }
  const source = { ...env };
  for (const name of Object.keys(source))
    if (/^(?:https?|no)_proxy$/i.test(name)) delete source[name];
  source.LC_ALL = 'C';
  const own = buildChildEnv({ consumer: 'git', platform: workspace.platform, source, set });
  if (!credentialEnv || protocol !== 'https') return own;
  // A program of the repository would read it.
  if (sandboxed) throw new KodaError('guardrail.denied');
  // These names are of one call, so no list has them.
  if (Object.keys(credentialEnv).some((name) => !/^KODA_[0-9A-F]{24}_[UP]$/.test(name)))
    throw new KodaError('core.internal');
  return { ...own, ...credentialEnv };
}
const TIMEOUTS: Readonly<Record<string, number>> = {
  status: 15000,
  diff: 15000,
  log: 15000,
  fetch: 120000,
  push: 120000,
  pull: 120000,
  clone: 1800000,
};
const OUTPUT_BYTES = 32 * 1024 * 1024;
function failureOf(i: GitInvocation, cmd: string, options: Execution) {
  return {
    cmd,
    protocol: options.protocol,
    restoring: cmd === 'stash' && ['pop', 'apply'].includes(i.argv[1] ?? ''),
    signed: !!i.identity && i.identity.signing.kind !== 'none',
    hooks: !!options.sandboxed,
    agent: !!i.agent,
  };
}
// check-ignore takes pathnames on stdin and rejects all pathspec magic, including literal.
export function literalPathspecs(argv: readonly string[]) {
  return argv.length === 3 &&
    argv[0] === 'check-ignore' &&
    argv[1] === '--stdin' &&
    argv[2] === '-z'
    ? []
    : ['--literal-pathspecs'];
}
export type Execute = ReturnType<typeof executor>;
export function executor(d: ProjectGitDeps, i: GitInvocation) {
  return async (argv: readonly string[], options: Execution = {}) => {
    i.signal.throwIfAborted();
    const cmd = argv[0]!;
    const { primary, protocol } = options;
    const forwardAgent = protocol === 'ssh' && d.hostId !== undefined && !!d.forwardAgent?.();
    const failure = (text = '', killed = false) =>
      gitFailure({
        ...failureOf(i, cmd, options),
        text,
        killed,
        withoutAgent: d.hostId !== undefined && !forwardAgent,
      });
    const extra = [
      ...fixed,
      ...(protocol ? ['protocol.' + protocol + '.allow=always'] : []),
      ...(options.overrides ?? []),
    ];
    const args = [
      '--no-pager',
      '--no-replace-objects',
      ...literalPathspecs(argv),
      ...GIT_HARDENING_ARGS,
      ...extra.flatMap((v) => ['-c', v]),
      ...argv,
    ];
    const limit = TIMEOUTS[cmd] ?? 60000;
    const timeoutMs = Math.max(1, Math.min(i.timeoutMs ?? limit, limit));
    if (primary || protocol) i.agent?.check();
    assertBinding(d);
    const diagnostics = diagnosticTail();
    const proc = await d.workspace
      .exec('git', args, {
        owner: 'git',
        ...(i.agent ? { runId: i.agent.runId, stepId: i.agent.stepId } : {}),
        cwd: i.cwd,
        env: environment(d, i, options),
        signal: i.signal,
        stdoutOnly: true,
        onStderr: diagnostics.push,
        timeoutMs,
        sandboxed: options.sandboxed ?? false,
        ...(forwardAgent ? { forwardAgent } : {}),
        ...(primary && i.stdin ? { stdin: i.stdin } : {}),
      })
      .catch((error: unknown) => {
        if (error instanceof KodaError) throw error;
        throw failure();
      });
    if (primary) i.agent?.dispatched?.();
    const output = collectOutput(i, cmd, primary);
    let finished = false;
    try {
      for await (const chunk of proc.output) {
        i.signal.throwIfAborted();
        output.push(chunk);
      }
      const { exitCode, signal } = await proc.exited;
      finished = true;
      i.signal.throwIfAborted();
      const killed = !!signal || exitCode === null;
      if (
        killed ||
        !(options.exit ?? (primary ? i.acceptExit : undefined) ?? [0]).includes(exitCode)
      )
        throw failure(diagnostics.text(), killed);
      return { stdout: output.finish(), exitCode };
    } catch (error) {
      if (!finished) proc.kill('SIGKILL');
      await proc.exited.catch(() => undefined);
      i.signal.throwIfAborted();
      if (error instanceof KodaError) throw error;
      throw failure();
    }
  };
}

function collectOutput(i: GitInvocation, cmd: string, primary?: boolean) {
  const consume = primary && cmd === 'diff' && !i.agent ? i.onDiffChunk : undefined;
  const chunks: Uint8Array[] = [];
  const cap = Math.min(OUTPUT_BYTES, primary ? (i.maxBytes ?? OUTPUT_BYTES) : OUTPUT_BYTES);
  let size = 0;
  return {
    push(chunk: Uint8Array) {
      size += chunk.byteLength;
      if (size > cap) throw new KodaError('rpc.payload_too_large');
      if (consume) consume(chunk);
      else chunks.push(chunk);
    },
    finish: () => (consume ? Buffer.alloc(0) : Buffer.concat(chunks, size)),
  };
}
