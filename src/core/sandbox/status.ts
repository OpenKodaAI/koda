import type { SandboxStatus } from '@koda/contracts/entities/guardrails';
import type { ProbeRunner } from '../processes';
import type { SandboxReason } from './ports';

/**
 * Whether the local sandbox can start (L09 §5.10). Each platform is asked the way the library
 * will use it, so a sandbox that would fail later fails here first and `execute` is denied
 * (`sandbox_unavailable`) instead of running unconfined (R109):
 * - Linux: `bwrap` and `socat` exist, bubblewrap can make the user, pid and network
 *   namespaces (`userns_restricted` when the kernel or AppArmor refuses them), the library's
 *   seccomp helper can make its nested user namespace inside them (`userns_restricted` too: an
 *   AppArmor policy that admits bubblewrap but strips the capabilities of its children refuses
 *   that one, and every confined command would fail; `helper_failed` when bubblewrap cannot start
 *   that file at all, which no setting of the system changes; a copy of bubblewrap is tried where
 *   the one of the system is restricted, R5671), and the ripgrep the library scans deny
 *   paths with runs (`rg_missing`; the same command the library is given);
 * - macOS: `sandbox-exec` applies a trivial profile (`seatbelt_failed` when it cannot);
 * - Windows: no sandbox by default (`unsandboxed`, L09 §5.10 Windows row);
 * - anything else: `not_applicable`.
 */

export interface ProbeOutcome {
  status: SandboxStatus;
  reason: SandboxReason | null;
  /** The message key shown with the status (`guardrails.sandbox.*`). */
  reasonKey: string | null;
  /** What the failing probe printed (stderr, capped), for the log only; never shown. */
  detail?: string;
  /** The bubblewrap that the library has to use. Absent: the one on PATH. */
  bwrap?: string;
}

const PROBE_TIMEOUT_MS = 10_000;

/** The namespaces every confined command gets; the program to run follows. */
const BWRAP_NAMESPACES = [
  '--ro-bind',
  '/',
  '/',
  '--dev',
  '/dev',
  '--unshare-user',
  '--unshare-pid',
  '--unshare-net',
  '--proc',
  '/proc',
  '--',
];

const SEATBELT_PROBE = ['-p', '(version 1)(allow default)', '/usr/bin/true'];

export async function probeSandbox(deps: {
  platform: NodeJS.Platform;
  probe: ProbeRunner;
  /** `/etc/os-release` text, `null` when absent (Ubuntu's AppArmor message, §5.10). */
  osRelease: () => string | null;
  /** The ripgrep command the library will be given; `null` is its default, `rg` on PATH. */
  ripgrep?: string | null;
  /** The library's seccomp helper (Linux); `null` when the library runs without one. */
  seccompHelper?: string | null;
  /** Linux: the copy of bubblewrap to try where the one of the system is held back (R5671). */
  ownBwrap?: () => Promise<string | null>;
}): Promise<ProbeOutcome> {
  const { platform, probe } = deps;
  if (platform === 'win32') return { status: 'unsandboxed', reason: null, reasonKey: null };
  if (platform === 'darwin') {
    const result = await probe.run('/usr/bin/sandbox-exec', SEATBELT_PROBE, PROBE_TIMEOUT_MS);
    return result.exitCode === 0 ? active() : unavailable('seatbelt_failed');
  }
  if (platform !== 'linux') return { status: 'not_applicable', reason: null, reasonKey: null };

  const restricted = (stderr: string): ProbeOutcome => {
    const outcome = { ...unavailable('userns_restricted'), detail: stderr.trim().slice(0, 300) };
    return isRestrictingUbuntu(deps.osRelease())
      ? { ...outcome, reasonKey: 'guardrails.sandbox.ubuntu_userns' }
      : outcome;
  };
  /** `null`: this bubblewrap starts, and so does the helper inside of it. */
  async function refusalOf(bwrap: string): Promise<ProbeOutcome | null> {
    const made = await probe.run(bwrap, [...BWRAP_NAMESPACES, '/bin/true'], PROBE_TIMEOUT_MS);
    if (made.notFound) return unavailable('bwrap_missing');
    if (made.exitCode !== 0) return restricted(made.stderr);
    if (!deps.seccompHelper) return null;
    // The helper unshares a user namespace of its own inside bubblewrap's and writes its
    // `setgroups` and id maps before it runs the command, as it does for every confined command.
    const nested = await probe.run(
      bwrap,
      [...BWRAP_NAMESPACES, deps.seccompHelper, '/bin/true'],
      PROBE_TIMEOUT_MS,
    );
    if (nested.stderr.includes(`bwrap: execvp ${deps.seccompHelper}: `))
      return { ...unavailable('helper_failed'), detail: nested.stderr.trim().slice(0, 300) };
    return nested.exitCode === 0 ? null : restricted(nested.stderr);
  }
  const refused = await refusalOf('bwrap');
  let own: string | null = null;
  if (refused?.reason === 'userns_restricted') own = (await deps.ownBwrap?.()) ?? null;
  if (refused && (own === null || (await refusalOf(own)))) return refused;
  const socat = await probe.run('socat', ['-V'], PROBE_TIMEOUT_MS);
  if (socat.notFound) return unavailable('socat_missing');
  const rg = await probe.run(deps.ripgrep ?? 'rg', ['--version'], PROBE_TIMEOUT_MS);
  if (rg.notFound || rg.exitCode !== 0) return unavailable('rg_missing');
  return own === null ? active() : { ...active(), bwrap: own };
}

function active(): ProbeOutcome {
  return { status: 'active', reason: null, reasonKey: null };
}

function unavailable(reason: SandboxReason): ProbeOutcome {
  return { status: 'unavailable', reason, reasonKey: `guardrails.sandbox.reason.${reason}` };
}

/** Ubuntu 23.10 and later restrict unprivileged user namespaces through AppArmor (§5.10). */
export function isRestrictingUbuntu(osRelease: string | null): boolean {
  if (!osRelease) return false;
  const field = (name: string) =>
    new RegExp(`^${name}="?([^"\\n]*)"?$`, 'm').exec(osRelease)?.[1] ?? '';
  if (field('ID') !== 'ubuntu') return false;
  const [major, minor] = field('VERSION_ID').split('.').map(Number);
  if (major === undefined || !Number.isFinite(major)) return false;
  return major > 23 || (major === 23 && (minor ?? 0) >= 10);
}
