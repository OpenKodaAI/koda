import { isKodaError } from '../../kernel';
import type { Execute } from './process';
import type { Setting } from './registry';

/**
 * What the installer of Git wrote for the whole computer and Git needs for its work (R5111): how a
 * line ends in a checkout, and whom TLS trusts. Git for Windows keeps both there. Koda reads no other
 * setting of that file, and none of these names a program.
 */
const CARRIED =
  /^(?:core\.(?:autocrlf|eol|symlinks)|http\.(?:sslbackend|sslcainfo|sslcapath|schannelusesslcainfo))$/;
const MAX_VALUE = 4_096;

export async function machineSettings(exec: Execute): Promise<ReadonlyMap<string, string>> {
  const found = new Map<string, string>();
  const argv = ['config', '--system', '--includes', '--list', '-z'];
  const { stdout, exitCode } = await exec(argv, { machine: true, exit: [0, 1, 128] }).catch(
    (error: unknown) => {
      // A computer without such a file is the usual case, and Git says so with an error.
      if (isKodaError(error) && error.code.startsWith('git.'))
        return { stdout: Buffer.alloc(0), exitCode: 128 };
      throw error;
    },
  );
  if (exitCode !== 0) return found;
  for (const pair of stdout.toString().split('\0')) {
    const at = pair.indexOf('\n');
    const [key, value] = [pair.slice(0, at).toLowerCase(), pair.slice(at + 1)];
    if (at > 0 && CARRIED.test(key) && value.length <= MAX_VALUE && !/\p{Cc}/u.test(value))
      found.set(key, value);
  }
  return found;
}

/** Only what the person and the repository leave open: a `-c` is stronger than their files. */
export function carried(machine: ReadonlyMap<string, string>, settings: readonly Setting[]) {
  const set = new Set(settings.map(({ key }) => key.toLowerCase()));
  return [...machine].flatMap(([key, value]) => (set.has(key) ? [] : [`${key}=${value}`]));
}
