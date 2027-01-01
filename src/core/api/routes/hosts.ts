import type { HostServices } from '@koda/contracts/rpc/connection-service';
import { call, type Implementer } from './shared';

/**
 * `hosts.*` and `code.cloneOnHost` (L24b §3.1). A method its module has not built yet answers
 * `rpc.not_found` and is not advertised.
 */
export function hostsRoutes(os: Implementer, services: HostServices = {}) {
  const h = services.hosts;
  return {
    hosts: {
      list: os.hosts.list.handler(call('hosts.list', h?.list)),
      get: os.hosts.get.handler(call('hosts.get', h?.get)),
      sshConfigAliases: os.hosts.sshConfigAliases.handler(
        call('hosts.sshConfigAliases', h?.sshConfigAliases),
      ),
      create: os.hosts.create.handler(call('hosts.create', h?.create)),
      update: os.hosts.update.handler(call('hosts.update', h?.update)),
      archive: os.hosts.archive.handler(call('hosts.archive', h?.archive)),
      abandon: os.hosts.abandon.handler(call('hosts.abandon', h?.abandon)),
      owed: os.hosts.owed.handler(call('hosts.owed', h?.owed)),
      resolveDeferred: os.hosts.resolveDeferred.handler(
        call('hosts.resolveDeferred', h?.resolveDeferred),
      ),
      forget: os.hosts.forget.handler(call('hosts.forget', h?.forget)),
      test: os.hosts.test.handler(call('hosts.test', h?.test)),
      trustKey: os.hosts.trustKey.handler(call('hosts.trustKey', h?.trustKey)),
      confirmProxyCommand: os.hosts.confirmProxyCommand.handler(
        call('hosts.confirmProxyCommand', h?.confirmProxyCommand),
      ),
      connect: os.hosts.connect.handler(call('hosts.connect', h?.connect)),
      disconnect: os.hosts.disconnect.handler(call('hosts.disconnect', h?.disconnect)),
      installCore: os.hosts.installCore.handler(call('hosts.installCore', h?.installCore)),
      updateCore: os.hosts.updateCore.handler(call('hosts.updateCore', h?.updateCore)),
      job: os.hosts.job.handler(call('hosts.job', h?.job)),
      probe: os.hosts.probe.handler(call('hosts.probe', h?.probe)),
      metrics: os.hosts.metrics.handler(call('hosts.metrics', h?.metrics)),
      browse: os.hosts.browse.handler(call('hosts.browse', h?.browse)),
      reattachMirror: os.hosts.reattachMirror.handler(
        call('hosts.reattachMirror', h?.reattachMirror),
      ),
      installRuntime: os.hosts.installRuntime.handler(
        call('hosts.installRuntime', h?.installRuntime),
      ),
      setAutonomy: os.hosts.setAutonomy.handler(call('hosts.setAutonomy', h?.setAutonomy)),
      autonomyStatus: os.hosts.autonomyStatus.handler(
        call('hosts.autonomyStatus', h?.autonomyStatus),
      ),
      takeOverAutomation: os.hosts.takeOverAutomation.handler(
        call('hosts.takeOverAutomation', h?.takeOverAutomation),
      ),
      forwards: {
        list: os.hosts.forwards.list.handler(call('hosts.forwards.list', h?.forwards?.list)),
        open: os.hosts.forwards.open.handler(call('hosts.forwards.open', h?.forwards?.open)),
        close: os.hosts.forwards.close.handler(call('hosts.forwards.close', h?.forwards?.close)),
      },
    },
    code: {
      cloneOnHost: os.code.cloneOnHost.handler(
        call('code.cloneOnHost', services.code?.cloneOnHost),
      ),
    },
  };
}
