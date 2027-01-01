import type { AutomationServices } from '@koda/contracts/rpc/connection-service';
import { call, type Implementer } from './shared';

/**
 * `automations.*`, `routines.*`, `eventSubscriptions.*` and `bridge.*` (L18).
 * A method its module has not built yet answers `rpc.not_found` and is not advertised.
 */
export function automationsRoutes(os: Implementer, services: AutomationServices = {}) {
  return {
    automations: {
      list: os.automations.list.handler(call('automations.list', services.automations?.list)),
      get: os.automations.get.handler(call('automations.get', services.automations?.get)),
      runs: os.automations.runs.handler(call('automations.runs', services.automations?.runs)),
      overview: os.automations.overview.handler(
        call('automations.overview', services.automations?.overview),
      ),
      upcoming: os.automations.upcoming.handler(
        call('automations.upcoming', services.automations?.upcoming),
      ),
      eventCatalog: os.automations.eventCatalog.handler(
        call('automations.eventCatalog', services.automations?.eventCatalog),
      ),
      previewSchedule: os.automations.previewSchedule.handler(
        call('automations.previewSchedule', services.automations?.previewSchedule),
      ),
      create: os.automations.create.handler(
        call('automations.create', services.automations?.create),
      ),
      update: os.automations.update.handler(
        call('automations.update', services.automations?.update),
      ),
      setEnabled: os.automations.setEnabled.handler(
        call('automations.setEnabled', services.automations?.setEnabled),
      ),
      duplicate: os.automations.duplicate.handler(
        call('automations.duplicate', services.automations?.duplicate),
      ),
      delete: os.automations.delete.handler(
        call('automations.delete', services.automations?.delete),
      ),
      runNow: os.automations.runNow.handler(
        call('automations.runNow', services.automations?.runNow),
      ),
      test: os.automations.test.handler(call('automations.test', services.automations?.test)),
      cancelRun: os.automations.cancelRun.handler(
        call('automations.cancelRun', services.automations?.cancelRun),
      ),
      setPrecheck: os.automations.setPrecheck.handler(
        call('automations.setPrecheck', services.automations?.setPrecheck),
      ),
      revealWebhookSecret: os.automations.revealWebhookSecret.handler(
        call('automations.revealWebhookSecret', services.automations?.revealWebhookSecret),
      ),
      rotateWebhookSecret: os.automations.rotateWebhookSecret.handler(
        call('automations.rotateWebhookSecret', services.automations?.rotateWebhookSecret),
      ),
      setWebhookSecret: os.automations.setWebhookSecret.handler(
        call('automations.setWebhookSecret', services.automations?.setWebhookSecret),
      ),
      sendTestDelivery: os.automations.sendTestDelivery.handler(
        call('automations.sendTestDelivery', services.automations?.sendTestDelivery),
      ),
      hostCopies: os.automations.hostCopies.handler(
        call('automations.hostCopies', services.automations?.hostCopies),
      ),
      installOnHost: os.automations.installOnHost.handler(
        call('automations.installOnHost', services.automations?.installOnHost),
      ),
      uninstallFromHost: os.automations.uninstallFromHost.handler(
        call('automations.uninstallFromHost', services.automations?.uninstallFromHost),
      ),
    },
    routines: {
      list: os.routines.list.handler(call('routines.list', services.routines?.list)),
      create: os.routines.create.handler(call('routines.create', services.routines?.create)),
      update: os.routines.update.handler(call('routines.update', services.routines?.update)),
      delete: os.routines.delete.handler(call('routines.delete', services.routines?.delete)),
    },
    eventSubscriptions: {
      list: os.eventSubscriptions.list.handler(
        call('eventSubscriptions.list', services.eventSubscriptions?.list),
      ),
      register: os.eventSubscriptions.register.handler(
        call('eventSubscriptions.register', services.eventSubscriptions?.register),
      ),
      setSecret: os.eventSubscriptions.setSecret.handler(
        call('eventSubscriptions.setSecret', services.eventSubscriptions?.setSecret),
      ),
      verify: os.eventSubscriptions.verify.handler(
        call('eventSubscriptions.verify', services.eventSubscriptions?.verify),
      ),
      remove: os.eventSubscriptions.remove.handler(
        call('eventSubscriptions.remove', services.eventSubscriptions?.remove),
      ),
    },
    bridge: {
      pairings: os.bridge.pairings.handler(call('bridge.pairings', services.bridge?.pairings)),
      startPairing: os.bridge.startPairing.handler(
        call('bridge.startPairing', services.bridge?.startPairing),
      ),
      unpair: os.bridge.unpair.handler(call('bridge.unpair', services.bridge?.unpair)),
      setSettings: os.bridge.setSettings.handler(
        call('bridge.setSettings', services.bridge?.setSettings),
      ),
    },
  };
}
