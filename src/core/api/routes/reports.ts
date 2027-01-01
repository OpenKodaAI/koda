import type { ReportServices } from '@koda/contracts/rpc/connection-service';
import { call, type Implementer } from './shared';

/**
 * `reports.*` with the M8 half of `usage.*` (L21) and of `status.*` (L22). A method its module has
 * not built yet answers `rpc.not_found` and is not advertised.
 */
export function reportsRoutes(os: Implementer, services: ReportServices = {}) {
  return {
    reports: {
      usage: os.reports.usage.handler(call('reports.usage', services.reports?.usage)),
      series: os.reports.series.handler(call('reports.series', services.reports?.series)),
      sessions: os.reports.sessions.handler(call('reports.sessions', services.reports?.sessions)),
      sessionSteps: os.reports.sessionSteps.handler(
        call('reports.sessionSteps', services.reports?.sessionSteps),
      ),
      limits: os.reports.limits.handler(call('reports.limits', services.reports?.limits)),
      export: os.reports.export.handler(call('reports.export', services.reports?.export)),
    },
    usage: {
      agentStats: os.usage.agentStats.handler(call('usage.agentStats', services.usage?.agentStats)),
      costOf: os.usage.costOf.handler(call('usage.costOf', services.usage?.costOf)),
      setAlertRule: os.usage.setAlertRule.handler(
        call('usage.setAlertRule', services.usage?.setAlertRule),
      ),
    },
    status: {
      syncNow: os.status.syncNow.handler(call('status.syncNow', services.status?.syncNow)),
      openPort: os.status.openPort.handler(call('status.openPort', services.status?.openPort)),
      processes: os.status.processes.handler(call('status.processes', services.status?.processes)),
    },
  };
}
