import type { WriteTx } from '../../db';
import type { EngineRuns, ExternalAuthority, ExternalDelivery } from '../../engine';
import type { CoveredSigning } from './covered';

/** Internal to verified bridge and automation producers. No renderer can supply this authority. */
export function buildExternalDelivery(
  runs: EngineRuns,
  signing: Pick<CoveredSigning, 'effective'>,
  registry: ExternalAuthority,
) {
  const authority: ExternalAuthority = {
    resolve(input) {
      const binding = registry.resolve(input);
      if (!binding) return null;
      if (input.kind === 'bridge' && binding.owner === true) return binding;
      const agent = signing.effective('agents', binding.agentId);
      return { ...binding, allowed: binding.allowed === true && agent?.perm_audience === 'anyone' };
    },
  };
  return {
    deliver: (input: ExternalDelivery, tx?: WriteTx) => runs.external.deliver(input, authority, tx),
    open: (input: ExternalDelivery, tx?: WriteTx) => runs.external.open(input, authority, tx),
    /** Archives the conversations and stops what still runs or waits in them. */
    close(tx: WriteTx, match: Parameters<EngineRuns['external']['close']>[1]): void {
      for (const id of runs.external.close(tx, match))
        for (const run of runs.store.nonTerminal(id)) runs.stopIn(tx, run.id, 'system');
    },
    disconnect: runs.external.disconnect,
  };
}
