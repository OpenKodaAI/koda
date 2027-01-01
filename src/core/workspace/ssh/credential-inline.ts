import { randomBytes } from 'node:crypto';
import * as z from 'zod';
import { KodaError } from '../../kernel';

/**
 * The credential of one Git command on a Windows host that gets no program of Koda (L20 §5.6). The
 * helper is a line for the `sh` of Git for Windows. It has the address that it may answer for and
 * the name of a variable of this one command, never the token itself. Programs of the same Windows
 * user can read the variable while the command runs, which the card of the host says.
 */

const HostSchema = z.string().regex(/^[a-z0-9.-]{1,253}(?::\d{1,5})?$/);
/** One line of the protocol of Git. More than that would add fields to the answer. */
const FieldSchema = z
  .string()
  .min(1)
  .max(8_192)
  // eslint-disable-next-line no-control-regex -- a control character is what is refused here
  .regex(/^[^\u0000-\u001f\u007f]+$/);

export interface InlineCredential {
  /** The value of `credential.helper`. */
  helper: string;
  /** For the Git command alone. */
  env: Record<string, string>;
}

/** Answers with this name and token for this address, and with nothing for another one. */
export function inlineCredential(
  url: Pick<URL, 'protocol' | 'host'>,
  answer: { username: string; password: string },
  random: (bytes: number) => Uint8Array = randomBytes,
): InlineCredential {
  const host = HostSchema.safeParse(url.host);
  if (url.protocol !== 'https:' || !host.success)
    throw new KodaError('git.credential_host_mismatch');
  const user = FieldSchema.safeParse(answer.username);
  const token = FieldSchema.safeParse(answer.password);
  // What was wrong with them is not said, because one of them is a secret.
  if (!user.success || !token.success) throw new KodaError('git.auth_failed');
  const name = `KODA_${Buffer.from(random(12)).toString('hex').toUpperCase()}`;
  const helper = [
    '!f(){ [ "$1" = get ] || exit 0; p=; h=; n=0;',
    'while IFS= read -r l && [ -n "$l" ]; do case "$l" in',
    'protocol=*) p=${l#*=}; n=$((n+1));; host=*) h=${l#*=}; n=$((n+1));; esac; done;',
    `[ "$n" = 2 ] && [ "$p" = https ] && [ "$h" = ${host.data} ] || exit 0;`,
    `printf "username=%s\\npassword=%s\\n" "$${name}_U" "$${name}_P"; }; f`,
  ].join(' ');
  return { helper, env: { [`${name}_U`]: user.data, [`${name}_P`]: token.data } };
}
