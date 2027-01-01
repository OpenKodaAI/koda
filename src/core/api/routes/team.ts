import type { TeamServices } from '@koda/contracts/rpc/connection-service';
import { call, type Implementer } from './shared';

/**
 * `channels.*` and `workers.*` (L19), `notifications.*` and the M7 half of `search.*` (L25).
 * A method its module has not built yet answers `rpc.not_found` and is not advertised.
 */
export function teamRoutes(os: Implementer, services: TeamServices = {}) {
  return {
    channels: {
      members: os.channels.members.handler(call('channels.members', services.channels?.members)),
      create: os.channels.create.handler(call('channels.create', services.channels?.create)),
      addMember: os.channels.addMember.handler(
        call('channels.addMember', services.channels?.addMember),
      ),
      removeMember: os.channels.removeMember.handler(
        call('channels.removeMember', services.channels?.removeMember),
      ),
      setLead: os.channels.setLead.handler(call('channels.setLead', services.channels?.setLead)),
    },
    workers: {
      list: os.workers.list.handler(call('workers.list', services.workers?.list)),
      stop: os.workers.stop.handler(call('workers.stop', services.workers?.stop)),
      continue: os.workers.continue.handler(call('workers.continue', services.workers?.continue)),
      reassign: os.workers.reassign.handler(call('workers.reassign', services.workers?.reassign)),
      cancel: os.workers.cancel.handler(call('workers.cancel', services.workers?.cancel)),
    },
    notifications: {
      test: os.notifications.test.handler(call('notifications.test', services.notifications?.test)),
      status: os.notifications.status.handler(
        call('notifications.status', services.notifications?.status),
      ),
      setPresence: os.notifications.setPresence.handler(
        call('notifications.setPresence', services.notifications?.setPresence),
      ),
    },
    search: {
      inConversation: os.search.inConversation.handler(
        call('search.inConversation', services.search?.inConversation),
      ),
      home: os.search.home.handler(call('search.home', services.search?.home)),
    },
  };
}
