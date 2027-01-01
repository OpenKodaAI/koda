import type { RemoteService } from '@koda/contracts/rpc/connection-service';
import { call, type Implementer } from './shared';

/**
 * `remote.*` (L24 §3.1). A method its module has not built yet answers `rpc.not_found` and is not
 * advertised.
 */
export function remoteRoutes(os: Implementer, r: RemoteService = {}) {
  return {
    status: os.remote.status.handler(call('remote.status', r?.status)),
    configure: os.remote.configure.handler(call('remote.configure', r?.configure)),
    enable: os.remote.enable.handler(call('remote.enable', r?.enable)),
    disable: os.remote.disable.handler(call('remote.disable', r?.disable)),
    verify: os.remote.verify.handler(call('remote.verify', r?.verify)),
    endInputGrant: os.remote.endInputGrant.handler(call('remote.endInputGrant', r?.endInputGrant)),
    pairing: {
      start: os.remote.pairing.start.handler(call('remote.pairing.start', r?.pairing?.start)),
      claim: os.remote.pairing.claim.handler(call('remote.pairing.claim', r?.pairing?.claim)),
      approve: os.remote.pairing.approve.handler(
        call('remote.pairing.approve', r?.pairing?.approve),
      ),
      reject: os.remote.pairing.reject.handler(call('remote.pairing.reject', r?.pairing?.reject)),
      result: os.remote.pairing.result.handler(call('remote.pairing.result', r?.pairing?.result)),
      registerWebauthn: os.remote.pairing.registerWebauthn.handler(
        call('remote.pairing.registerWebauthn', r?.pairing?.registerWebauthn),
      ),
    },
    devices: {
      list: os.remote.devices.list.handler(call('remote.devices.list', r?.devices?.list)),
      update: os.remote.devices.update.handler(call('remote.devices.update', r?.devices?.update)),
      renew: os.remote.devices.renew.handler(call('remote.devices.renew', r?.devices?.renew)),
      revoke: os.remote.devices.revoke.handler(call('remote.devices.revoke', r?.devices?.revoke)),
      registerWebauthn: os.remote.devices.registerWebauthn.handler(
        call('remote.devices.registerWebauthn', r?.devices?.registerWebauthn),
      ),
      allowWebauthnRegistration: os.remote.devices.allowWebauthnRegistration.handler(
        call('remote.devices.allowWebauthnRegistration', r?.devices?.allowWebauthnRegistration),
      ),
      clearWebauthn: os.remote.devices.clearWebauthn.handler(
        call('remote.devices.clearWebauthn', r?.devices?.clearWebauthn),
      ),
    },
    push: {
      subscribe: os.remote.push.subscribe.handler(
        call('remote.push.subscribe', r?.push?.subscribe),
      ),
      unsubscribe: os.remote.push.unsubscribe.handler(
        call('remote.push.unsubscribe', r?.push?.unsubscribe),
      ),
      test: os.remote.push.test.handler(call('remote.push.test', r?.push?.test)),
    },
  };
}
