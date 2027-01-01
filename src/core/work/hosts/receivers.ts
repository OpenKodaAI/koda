import type { EventReceivers } from '../intake';
import type { Notes } from './notes';
import type { HostSeam } from './ports';

/**
 * The second registration of a resource that an installed automation watches (L18 §5.16, R82): the
 * vendor also posts to the host. The one of this computer stays as it is.
 */

const PREFIX = 'host:';

export function createReceivers({ seam, notes }: { seam: HostSeam; notes: Notes }): EventReceivers {
  return {
    base: (receiver) =>
      receiver.startsWith(PREFIX)
        ? (seam.host(receiver.slice(PREFIX.length))?.webhookBase ?? null)
        : null,
    wanted: () =>
      seam.installs
        .wanted()
        .filter(({ hostId }) => seam.host(hostId)?.webhookBase)
        .flatMap(({ automationId, hostId }) =>
          (notes.get(automationId)?.watches ?? []).map((watched) => ({
            ...watched,
            receiver: `${PREFIX}${hostId}`,
          })),
        ),
  };
}
