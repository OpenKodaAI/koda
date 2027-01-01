import { join } from 'node:path';
import { KodaError, type Clock } from '../kernel';
import type { ExecHandle } from '../workspace';
import type { KnowledgeGitDeps } from './ports';
import { gitEnvironment, hardened, invalid, unavailable } from './policy';

const REPOSITORY = 'repo';
const OUTPUT_BYTES = 32 * 1024 * 1024;
const DEADLINES = new Map([
  ['diff', 15_000],
  ['fetch', 120_000],
  ['clone', 30 * 60_000],
]);
const PLUMBING_TIMEOUT_MS = 60_000;
const CHECK_GROWTH_MS = 50;

interface Options {
  inRepo?: boolean;
  network?: readonly string[];
  stdin?: Uint8Array;
  measure?(mode?: 'sample'): Promise<void>;
}

function watch(clock: Clock, proc: ExecHandle, measure: Options['measure']) {
  let stopped = false;
  let failure: unknown;
  let cancel: (() => void) | undefined;
  let active: Promise<void> | undefined;
  function schedule() {
    if (!measure || stopped) return;
    cancel = clock.setTimer(CHECK_GROWTH_MS, () => {
      active = measure('sample').then(schedule, (error: unknown) => {
        failure = error;
        proc.kill('SIGKILL');
      });
    });
  }
  schedule();
  return async () => {
    stopped = true;
    cancel?.();
    await active;
    if (failure) throw failure;
  };
}

/** Only the private metadata directory and sterile home are ever visible as Git roots. */
export class Git {
  readonly repo: string;
  constructor(
    private readonly d: Pick<KnowledgeGitDeps, 'workspace' | 'env' | 'clock'>,
    readonly home: string,
    readonly signal: AbortSignal,
  ) {
    this.repo = join(home, REPOSITORY);
  }

  async requireGit(remote: boolean) {
    if (this.d.workspace.target.kind !== 'local') throw unavailable();
    const version = (await this.run(['version'], 512)).toString();
    const match = /^git version (\d+)\.(\d+)(?:\.|\s|$)/.exec(version);
    if (!match || Number(match[1]) < 2 || (Number(match[1]) === 2 && Number(match[2]) < 39))
      throw unavailable();
    if (!remote) return;
    const keys = (await this.run(['help', '--config'], 1024 * 1024)).toString();
    if (!/^http\.curloptresolve\r?$/im.test(keys)) throw unavailable();
  }

  async *stream(args: readonly string[], options: Options = {}) {
    this.signal.throwIfAborted();
    const { workspace, env, clock } = this.d;
    const argv = [
      ...hardened(this.home, options.network),
      ...(options.inRepo ? ['--git-dir=' + REPOSITORY] : []),
      ...args,
    ];
    const proc = await workspace
      .exec('git', argv, {
        owner: 'git',
        cwd: this.home,
        stdoutOnly: true,
        signal: this.signal,
        timeoutMs: DEADLINES.get(args[0]!) ?? PLUMBING_TIMEOUT_MS,
        env: gitEnvironment(env, workspace.platform, this.home, !!options.network),
        ...(options.stdin ? { stdin: options.stdin } : {}),
      })
      .catch(() => {
        throw unavailable();
      });
    const stop = watch(clock, proc, options.measure);
    let remaining = OUTPUT_BYTES;
    let complete = false;
    let result;
    try {
      for await (const chunk of proc.output) {
        this.signal.throwIfAborted();
        remaining -= chunk.byteLength;
        if (remaining < 0) throw new KodaError('knowledge.too_large');
        yield chunk;
      }
      complete = true;
    } finally {
      if (!complete) proc.kill('SIGKILL');
      try {
        result = await proc.exited;
      } finally {
        await stop();
      }
    }
    this.signal.throwIfAborted();
    await options.measure?.();
    if (result.exitCode !== 0) throw options.network || result.signal ? unavailable() : invalid();
  }

  async run(args: readonly string[], cap: number, options?: Options) {
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const bytes of this.stream(args, options)) {
      size += bytes.byteLength;
      if (size > cap) throw invalid();
      chunks.push(bytes);
    }
    return Buffer.concat(chunks, size);
  }

  async init(algorithm: 'sha1' | 'sha256', measure: NonNullable<Options['measure']>) {
    await this.run(
      ['init', '--bare', '--template=', '--quiet', '--object-format=' + algorithm, '--', this.repo],
      512,
      { measure },
    );
  }
}
