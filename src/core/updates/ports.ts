import type { Activity, CoreToMainMethod } from '@koda/contracts/host-bridge';
import type { BridgeParams, BridgeResult } from '@koda/contracts/host-bridge';
import type { KodaOutputs } from '@koda/contracts/rpc';
import type { DomainBus } from '../kernel';

type UpdateMethod = Extract<CoreToMainMethod, `update.${string}`>;

/** As the contract reads it from main. */
export type UpdateState = KodaOutputs['updates']['check']['value'];

export interface UpdatesDeps {
  bridge: {
    call<M extends UpdateMethod>(method: M, params: BridgeParams<M>): Promise<BridgeResult<M>>;
  };
  /** Until main tells it. */
  initial: UpdateState;
  activity(): Activity;
  bus: Pick<DomainBus, 'emit'>;
  changeSeq(): number;
}
