import { stripVTControlCharacters } from 'node:util';
import { KodaError, type KodaErrorCode } from '../../kernel';

/** Enough for the last lines of Git and SSH. Hooks can print much more. */
const KEPT_BYTES = 16 * 1024;
const HOOK_CHARS = 2000;

/** The end of a command's stderr. It only classifies the failure and is never logged (R4087). */
export function diagnosticTail() {
  let tail = Buffer.alloc(0);
  return {
    push(chunk: Uint8Array) {
      tail = Buffer.concat([tail, chunk]).subarray(-KEPT_BYTES);
    },
    text: () => tail.toString(),
  };
}

export interface FailedCommand {
  cmd: string;
  /** Its stderr. The child runs with `LC_ALL=C`, and OpenSSH has no translations. */
  text: string;
  protocol?: 'https' | 'ssh' | undefined;
  /** It ran out of time. */
  killed?: boolean;
  /** `stash pop` or `stash apply`. */
  restoring?: boolean;
  signed?: boolean;
  hooks?: boolean;
  /** Hook output comes from the repository, so it stays out of an agent's context. */
  agent?: boolean;
  /** It ran on a host that does not get the SSH agent of this computer. */
  withoutAgent?: boolean;
}

const LOCKED = /Unable to create '[^\n]*\.lock': File exists/;
const NO_REF = /couldn't find remote ref|Remote branch [^\n]* not found/i;
const UNREACHABLE =
  /Could not resolve hostname|Connection (?:timed out|refused|reset|closed)|Operation timed out|Network is unreachable|No route to host/i;
const HTTP_AUTH =
  /Authentication failed for|could not read (?:Username|Password)|returned error: 40[13]\b|HTTP 40[13]\b/i;

const UNSIGNED = /failed to write commit object/i;
const READS_REF = new Set(['rev-parse', 'show-ref', 'show', 'rev-list', 'remote']);

function transferCode({ protocol, text, killed }: FailedCommand): KodaErrorCode | undefined {
  if (NO_REF.test(text)) return 'git.ref_not_found';
  if (protocol === 'ssh')
    return killed || UNREACHABLE.test(text) ? 'git.network' : 'git.ssh_auth_failed';
  return HTTP_AUTH.test(text) ? 'git.auth_failed' : undefined;
}

function hookFailure({ text, agent }: FailedCommand) {
  const output = stripVTControlCharacters(text)
    // eslint-disable-next-line no-control-regex -- a hook may print any byte, and only text is shown
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '')
    .trim()
    .slice(-HOOK_CHARS);
  return new KodaError('git.hook_failed', output && !agent ? { params: { output } } : {});
}

export function gitFailure(failed: FailedCommand): KodaError {
  const { cmd, protocol, text } = failed;
  if (LOCKED.test(text)) return new KodaError('git.index_locked');
  if (cmd === 'lfs') return new KodaError('git.lfs_missing');
  if (protocol) {
    const fallback = cmd === 'clone' ? 'git.clone_failed' : 'git.network';
    const code = transferCode(failed) ?? fallback;
    const other = failed.withoutAgent && code === 'git.ssh_auth_failed';
    return new KodaError(code, other ? { params: { context: 'onHost' } } : {});
  }
  if (/not a git repository/i.test(text)) return new KodaError('git.not_a_repository');
  if (failed.restoring) return new KodaError('git.stash_conflict');
  if (READS_REF.has(cmd)) return new KodaError('git.ref_not_found');
  if (cmd === 'commit') {
    if (failed.signed && (!failed.hooks || UNSIGNED.test(text)))
      return new KodaError('git.signing_failed');
    // Git explains an empty commit on stdout.
    return failed.hooks
      ? hookFailure(failed)
      : new KodaError(text ? 'git.command_failed' : 'git.nothing_staged');
  }
  return new KodaError('git.command_failed');
}
