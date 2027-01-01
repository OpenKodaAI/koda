import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import { describe } from 'vitest';
import { isMusl } from './target';

/** The few calls to the `docker` command that the tests need (R4470). */

/** Settings that a build behind a proxy needs. Nothing else of this computer goes in. */
const PROXY = ['http_proxy', 'https_proxy', 'HTTP_PROXY', 'HTTPS_PROXY'];

export interface DockerResult {
  code: number;
  out: string;
  err: string;
}

export function docker(args: readonly string[], input?: string | Buffer): Promise<DockerResult> {
  return new Promise((resolve, reject) => {
    const child = spawn('docker', args, { stdio: 'pipe' });
    const [out, err]: [Buffer[], Buffer[]] = [[], []];
    child.stdout.on('data', (chunk: Buffer) => out.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => err.push(chunk));
    child.stdin.on('error', () => undefined);
    child.on('error', reject);
    child.on('close', (code) =>
      resolve({
        code: code ?? 1,
        out: Buffer.concat(out).toString(),
        err: Buffer.concat(err).toString(),
      }),
    );
    child.stdin.end(input);
  });
}

/** Like `docker`, and an exit other than 0 is an error. */
export async function dockerOk(args: readonly string[], input?: string | Buffer): Promise<string> {
  const { code, out, err } = await docker(args, input);
  if (code !== 0) throw new Error(`docker ${args[0] ?? ''} ended with ${code}: ${err.trim()}`);
  return out;
}

export function dockerPipe(args: readonly string[]): ChildProcess {
  return spawn('docker', args, { stdio: ['pipe', 'pipe', 'ignore'] });
}

const running = spawnSync('docker', ['info'], { stdio: 'ignore' }).status === 0;
if (!running) console.warn('Docker does not answer. The tests with a container did not run.');

/** A suite that needs the container. Without Docker it fails in CI and is skipped elsewhere. */
export const describeSsh = describe.skipIf(!running && !process.env['CI']);

export async function buildImage(target: 'host' | 'systemd'): Promise<string> {
  // Alpine has no systemd, so `systemd` is always the one of Debian.
  const alpine = isMusl && target === 'host';
  const tag = `koda-ssh-test:${alpine ? 'alpine' : target}`;
  const file = join(import.meta.dirname, alpine ? 'alpine.Dockerfile' : 'Dockerfile');
  const args = PROXY.flatMap((name) => (process.env[name] ? ['--build-arg', name] : []));
  await dockerOk([
    'build',
    '--network=host',
    ...(alpine ? [] : [`--target=${target}`]),
    `--file=${file}`,
    ...args,
    `--tag=${tag}`,
    import.meta.dirname,
  ]);
  return tag;
}

/** The machine ends with the job, so a container may be `--privileged` there (R4488). */
export const privileged = process.env['KODA_SSH_PRIVILEGED'] === '1';
