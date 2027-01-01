import type { EventPayload } from '@koda/contracts/events';
import { CliRuntimeSchema } from '@koda/contracts/entities/provider';
import { isKodaError } from '../../kernel';
import type { CoveredSigning } from './covered';
import type { buildRuntimes } from './m6-runtimes';

/** Who besides the owner may give an agent work (L09 §5.6.1, L10 §5.5.1). */

export interface Outsiders {
  /** The signed audience of the agent, read now. Without a valid signature it is `only-me`. */
  allowed(agentId: string): boolean;
  /** The runtime that keeps outsiders away from an agent whose audience lets them in. */
  unacknowledged(
    agentId: string,
  ): Pick<EventPayload<'bridge.message_dropped'>, 'runtime' | 'target'>;
}

export function outsiders(
  signing: Pick<CoveredSigning, 'effective'>,
  runtimes: () => Pick<ReturnType<typeof buildRuntimes>, 'enforcement'>,
): Outsiders {
  const allowed = (agentId: string) =>
    signing.effective('agents', agentId)?.['perm_audience'] === 'anyone';
  return {
    allowed,
    unacknowledged(agentId) {
      if (!allowed(agentId)) return {};
      try {
        const { external, runtime, target } = runtimes().enforcement(agentId);
        return external.ackRequired ? { runtime: CliRuntimeSchema.parse(runtime), target } : {};
      } catch (error) {
        if (isKodaError(error) && /^(runtime|provider)\./.test(error.code)) return {};
        throw error;
      }
    },
  };
}
