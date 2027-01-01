import type { Clock, IdGenerator } from '../../kernel';
import { KodaError } from '../../kernel';
import { createHostRemoval } from '../install';
import type { HostLink } from '../ports';
import { POSIX_COMMAND, runScript, WINDOWS_COMMAND, windowsLine } from '../script';
import type { RemoveFromHost } from './deps';

/** What this desktop has on a host: whether it is there, and its removal (§5.23). */
export function placeOverLink(deps: {
  clock: Clock;
  ids: IdGenerator;
  /** Koda put a Core there, so its folder is there. A running one keeps its folder (R4663). */
  hasCore(hostId: string): boolean;
  /** The key of the machine that this link leads to, when Koda knows it. */
  keyOf(hostId: string): string | null;
  /** The folder of this desktop is deleted there. What is left is shared with other desktops. */
  gone?(hostId: string): void;
}): { isThere(link: HostLink, signal: AbortSignal): Promise<boolean>; remove: RemoveFromHost } {
  const removal = createHostRemoval(deps);
  /** Removals that began, by host: the end of one may never have been heard (R5432). */
  const begun = new Map<string, string>();
  const placeOf = ({ hostId, namespace }: HostLink) => {
    const key = deps.keyOf(hostId);
    return key === null ? undefined : `${key} ${namespace}`;
  };

  const over = (link: HostLink) => {
    const windows = link.platform === 'windows';
    return {
      namespace: link.namespace,
      ...(windows ? { target: 'win32-x64' as const } : {}),
      script: (text: string, options: { timeoutMs: number; signal: AbortSignal }) =>
        windows
          ? runScript(link.exec, WINDOWS_COMMAND, windowsLine(text), options, deps.clock)
          : runScript(link.exec, POSIX_COMMAND, text, options, deps.clock),
    };
  };
  const isThere = async (link: HostLink, signal: AbortSignal) => {
    const before = begun.get(link.hostId);
    return (
      (before !== undefined && before === placeOf(link)) || removal.isThere(over(link), signal)
    );
  };

  return {
    isThere,
    async remove(link, signal) {
      const { hostId } = link;
      const host = over(link);
      if (deps.hasCore(hostId)) {
        // Nothing is taken away at a place that is not the one where Koda put its Core.
        if (!(await isThere(link, signal))) throw new KodaError('host.place_changed');
        const place = placeOf(link);
        if (place !== undefined) begun.set(hostId, place);
        // First, so that nothing starts the Core again behind the stop.
        await removal.removeBoot(host, signal);
        await removal.stopCore(host, signal);
      }
      await removal.removeNamespace(host, signal, () => {
        begun.delete(hostId);
        deps.gone?.(hostId);
      });
    },
  };
}
