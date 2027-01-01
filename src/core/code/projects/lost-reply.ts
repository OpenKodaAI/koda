import { isKodaError } from '../../kernel';
import type { WorkingCopy } from '../ports';
import type { ProjectsDeps } from './ports';
import { commands } from './shared';

/**
 * A change on a host whose reply was lost with the link (L24b §5.8). It is looked up when the link
 * is back and never made again: a second commit or push would be another one.
 */

const AWAY = new Set<string>(['host.offline', 'host.unreachable']);
/** The host went away while it was asked. */
export const isAway = (error: unknown) => isKodaError(error) && AWAY.has(error.code);

/**
 * `made` says whether the change is there. When it is not, or the host stays away, the caller hears
 * that the host is offline, which is all that Koda knows.
 */
export async function lookedUp<T>(
  d: Pick<ProjectsDeps, 'place' | 'hostId'>,
  signal: AbortSignal | undefined,
  change: () => Promise<T>,
  made: () => Promise<T | undefined>,
): Promise<T> {
  try {
    return await change();
  } catch (error) {
    if (!d.hostId || !d.place || !isAway(error)) throw error;
    try {
      await d.place(d.hostId).back(signal);
      const found = await made();
      if (found !== undefined) return found;
    } catch (again) {
      signal?.throwIfAborted();
      if (!isAway(again)) throw again;
    }
    throw error;
  }
}

/** Git removes blank lines and the blanks at the end of a line. */
const words = (text: string) => text.split(/\s+/).filter(Boolean).join(' ');

/** What `HEAD` is, with what it came from. Null before the first commit. */
async function headOf(d: ProjectsDeps, w: WorkingCopy, signal?: AbortSignal) {
  const { data, exitCode } = await commands(
    d,
    w.root,
    signal,
  )(['log', '-1', '--format=%H%x00%P%x00%B', 'HEAD', '--'], { acceptExit: [0, 128] });
  const [sha = '', parents = '', message = ''] = data.split('\0');
  return exitCode ? null : { sha, parents, message: words(message) };
}

/** Commits, and knows afterwards whether it did. */
export async function commitOnce(
  d: ProjectsDeps,
  w: WorkingCopy,
  { message, amend, signal }: { message: string; amend: boolean; signal: AbortSignal | undefined },
  commit: () => Promise<unknown>,
) {
  if (!d.hostId) return void (await commit());
  const before = await headOf(d, w, signal);
  const parents = amend ? (before?.parents ?? '') : (before?.sha ?? '');
  await lookedUp(
    d,
    signal,
    async () => (await commit(), true),
    async () => {
      const now = await headOf(d, w, signal);
      return now &&
        now.sha !== before?.sha &&
        now.parents === parents &&
        now.message === words(message)
        ? true
        : undefined;
    },
  );
}
