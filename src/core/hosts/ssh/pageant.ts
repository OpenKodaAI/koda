import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { Duplex } from 'node:stream';
import { finished } from 'node:stream/promises';
import ssh2 from 'ssh2';
import { unpackedPath } from '../../kernel';
import type { SpawnedProcess } from '../../processes';
import type { ProxyRunner } from './transport';

/** The largest message that Pageant takes. */
const MOST_BYTES = 262_144;

/**
 * The program of `ssh2` that speaks to Pageant. `ssh2` starts it from its own folder, which is
 * inside the archive of a packaged app, where Windows cannot start a file (L29 §5.2).
 */
export const pageantProgram = (
  library = dirname(createRequire(import.meta.url).resolve('ssh2/package.json')),
): string => unpackedPath(join(library, 'util', 'pagent.exe'));

/** One program for each request: its argument is the length, and the request is its input. */
class PageantStream extends Duplex {
  #request = Buffer.alloc(0);
  #child: SpawnedProcess | undefined;

  constructor(
    private readonly runner: ProxyRunner,
    private readonly program: string,
  ) {
    super();
  }

  override _read(): void {}

  override _write(data: Buffer, _: BufferEncoding, done: (error?: Error) => void): void {
    this.#request = Buffer.concat([this.#request, data]);
    if (this.#request.length < 4) return done();
    const length = 4 + this.#request.readUInt32BE(0);
    if (length > MOST_BYTES || this.#request.length > length)
      return done(new Error('not one agent request'));
    if (this.#request.length < length) return done();
    const request = this.#request;
    this.#request = Buffer.alloc(0);
    void this.#ask(request).then(
      () => done(),
      () => done(new Error('Pageant did not answer')),
    );
  }

  async #ask(request: Buffer): Promise<void> {
    const child = await this.runner.spawner.spawn({
      owner: 'tool',
      runId: null,
      stepId: null,
      command: this.program,
      args: [String(request.length)],
      cwd: this.runner.cwd,
      env: this.runner.env(),
      sandboxed: false,
    });
    this.#child = child;
    const { stdin, stdout } = child;
    if (!stdin || !stdout || this.destroyed) {
      child.kill();
      throw new Error('no pipes');
    }
    child.stderr?.resume();
    stdout.on('data', (reply: Buffer) => this.push(reply));
    const read = finished(stdout);
    // A program that ended early closes its input, and its code says why.
    stdin.on('error', () => undefined);
    stdin.end(request);
    const [{ exitCode }] = await Promise.all([child.exited, read]);
    this.#child = undefined;
    if (exitCode !== 0) throw new Error('ended with ' + String(exitCode));
  }

  override _final(done: () => void): void {
    this.#child?.kill();
    done();
  }

  override _destroy(error: Error | null, done: (error: Error | null) => void): void {
    this.#child?.kill();
    done(error);
  }
}

export class Pageant extends ssh2.OpenSSHAgent {
  constructor(
    private readonly runner: ProxyRunner,
    private readonly program = pageantProgram(),
  ) {
    super('pageant');
  }

  override getStream(done: Parameters<NonNullable<ssh2.BaseAgent['getStream']>>[0]): void {
    done(undefined, new PageantStream(this.runner, this.program));
  }
}
