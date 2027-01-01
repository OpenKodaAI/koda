import { posix } from 'node:path';
import { KodaError } from '../../../kernel';
import type { SpawnedProcess } from '../../../processes';
import type { ProxyRunner } from '../transport';

/** What the client of the system needs of this computer (L24b §5.2). */

/** A terminal of this computer around one command. The client passes its size and modes on. */
export interface LocalTerminal {
  output: AsyncIterable<Uint8Array>;
  exited: Promise<{ exitCode: number | null }>;
  write(data: Uint8Array): void;
  resize(cols: number, rows: number): void;
  kill(): void;
}
export type OpenTerminal = (request: {
  command: string;
  args: readonly string[];
  env: Readonly<Record<string, string>>;
  cwd: string;
  cols: number;
  rows: number;
}) => Promise<LocalTerminal>;

export interface SystemClient extends ProxyRunner {
  /** Absent where this computer offers no terminal. */
  terminal?: OpenTerminal | undefined;
}

export const withoutAsking = ({
  SSH_ASKPASS: _program,
  SSH_ASKPASS_REQUIRE: _when,
  ...env
}: Record<string, string>): Record<string, string> => env;

export const spawnTool = (
  { spawner, env, cwd }: ProxyRunner,
  command: string,
  args: readonly string[],
  options: { env?: Readonly<Record<string, string>>; stdin?: 'pipe' | 'ignore' } = {},
): Promise<SpawnedProcess> =>
  spawner.spawn({
    owner: 'tool',
    runId: null,
    stepId: null,
    command,
    args,
    cwd,
    // Only the program of Koda answers a question, never one of the user's environment.
    env: { ...withoutAsking(env()), LC_ALL: 'C', ...options.env },
    sandboxed: false,
    stdin: options.stdin ?? 'ignore',
  });

const MOST = 256 * 1024;

/** A short command that is read to its end. */
export async function runTool(
  runner: ProxyRunner,
  command: string,
  args: readonly string[],
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const child = await spawnTool(runner, command, args);
  const read = async (from: AsyncIterable<Buffer> | null) => {
    let text = '';
    for await (const chunk of from ?? []) if (text.length < MOST) text += chunk.toString('utf8');
    return text;
  };
  const [{ exitCode: code }, stdout, stderr] = await Promise.all([
    child.exited,
    read(child.stdout),
    read(child.stderr),
  ]);
  return { code, stdout, stderr };
}

/** One value of `-o`, so that `ssh` reads exactly this text. */
export function setting(name: string, value: string): string[] {
  if (/[\p{Cc}"\\]/u.test(value)) throw new KodaError('host.invalid', { detail: name });
  return ['-o', `${name}="${value}"`];
}
/** The same for a setting in which `ssh` reads `%h` and the like. */
export const pathSetting = (name: string, value: string) =>
  setting(name, value.replaceAll('%', '%%'));

export const configFile = (home: string) => posix.join(home, '.ssh', 'config');
