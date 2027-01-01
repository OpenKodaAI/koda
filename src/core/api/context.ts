import type { Principal } from '@koda/contracts/principal';
import type { StreamHandle } from './ports';

/** Per-connection context. The principal comes from the channel, never from input (L01 §5.9). */
export interface RpcContext {
  principal: Principal;
  clientId: string;
  /** Set by the interceptor on a stream call: the subscription's registry slot and credit. */
  stream?: StreamHandle;
}
