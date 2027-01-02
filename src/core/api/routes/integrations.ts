import type { FormAccess } from '../../secrets';
import { authorizeReference } from './connection-forms';
import type { IntegrationsService } from '../../integrations';
import { type Implementer, notImplemented } from './shared';

export function integrationsRoutes(
  os: Implementer,
  service?: IntegrationsService,
  forms?: FormAccess,
) {
  return {
    list: os.integrations.list.handler(
      service
        ? ({ input, context, signal }) =>
            service.list(input, { ...context, signal: context.stream?.signal ?? signal })
        : notImplemented('integrations.list'),
    ),
    get: os.integrations.get.handler(
      service
        ? ({ input, context, signal }) =>
            service.get(input, { ...context, signal: context.stream?.signal ?? signal })
        : notImplemented('integrations.get'),
    ),
    listActivity: os.integrations.listActivity.handler(
      service
        ? ({ input, context, signal }) =>
            service.listActivity(input, { ...context, signal: context.stream?.signal ?? signal })
        : notImplemented('integrations.listActivity'),
    ),
    connectMethods: os.integrations.connectMethods.handler(
      service
        ? ({ input, context, signal }) =>
            service.connectMethods(input, { ...context, signal: context.stream?.signal ?? signal })
        : notImplemented('integrations.connectMethods'),
    ),
    takeCopied: os.integrations.takeCopied.handler(
      service
        ? ({ input, context, signal }) =>
            service.takeCopied(input, { ...context, signal: context.stream?.signal ?? signal })
        : notImplemented('integrations.takeCopied'),
    ),
    act: os.integrations.act.handler(
      service
        ? ({ input, context, signal }) =>
            service.act(input, { ...context, signal: context.stream?.signal ?? signal })
        : notImplemented('integrations.act'),
    ),
    startConnect: os.integrations.startConnect.handler(
      service
        ? ({ input, context, signal }) => {
            authorizeReference(forms, context.clientId, input.input?.secretFormId, {
              kind: 'integration-connect',
              id: input.id,
            });
            return service.startConnect(input, {
              ...context,
              signal: context.stream?.signal ?? signal,
            });
          }
        : notImplemented('integrations.startConnect'),
    ),
    cancelConnect: os.integrations.cancelConnect.handler(
      service
        ? ({ input, context, signal }) =>
            service.cancelConnect(input, { ...context, signal: context.stream?.signal ?? signal })
        : notImplemented('integrations.cancelConnect'),
    ),
    nameAccount: os.integrations.nameAccount.handler(
      service
        ? ({ input, context, signal }) =>
            service.nameAccount(input, { ...context, signal: context.stream?.signal ?? signal })
        : notImplemented('integrations.nameAccount'),
    ),
    setDefaultAccount: os.integrations.setDefaultAccount.handler(
      service
        ? ({ input, context, signal }) =>
            service.setDefaultAccount(input, {
              ...context,
              signal: context.stream?.signal ?? signal,
            })
        : notImplemented('integrations.setDefaultAccount'),
    ),
    setAccountAgents: os.integrations.setAccountAgents.handler(
      service
        ? ({ input, context, signal }) =>
            service.setAccountAgents(input, {
              ...context,
              signal: context.stream?.signal ?? signal,
            })
        : notImplemented('integrations.setAccountAgents'),
    ),
    setAgentAccess: os.integrations.setAgentAccess.handler(
      service
        ? ({ input, context, signal }) =>
            service.setAgentAccess(input, { ...context, signal: context.stream?.signal ?? signal })
        : notImplemented('integrations.setAgentAccess'),
    ),
    setScopeEnabled: os.integrations.setScopeEnabled.handler(
      service
        ? ({ input, context, signal }) =>
            service.setScopeEnabled(input, { ...context, signal: context.stream?.signal ?? signal })
        : notImplemented('integrations.setScopeEnabled'),
    ),
    disconnectAccount: os.integrations.disconnectAccount.handler(
      service
        ? ({ input, context, signal }) =>
            service.disconnectAccount(input, {
              ...context,
              signal: context.stream?.signal ?? signal,
            })
        : notImplemented('integrations.disconnectAccount'),
    ),
    disconnectAll: os.integrations.disconnectAll.handler(
      service
        ? ({ input, context, signal }) =>
            service.disconnectAll(input, { ...context, signal: context.stream?.signal ?? signal })
        : notImplemented('integrations.disconnectAll'),
    ),
    setAllowOnHosts: os.integrations.setAllowOnHosts.handler(
      service
        ? ({ input, context, signal }) =>
            service.setAllowOnHosts(input, { ...context, signal: context.stream?.signal ?? signal })
        : notImplemented('integrations.setAllowOnHosts'),
    ),
    setApiCredential: os.integrations.setApiCredential.handler(
      service
        ? ({ input, context, signal }) => {
            authorizeReference(forms, context.clientId, input.secretFormId, {
              kind: 'integration-connect',
              id: input.accountId,
            });
            return service.setApiCredential(input, {
              ...context,
              signal: context.stream?.signal ?? signal,
            });
          }
        : notImplemented('integrations.setApiCredential'),
    ),
    authorizeHost: os.integrations.authorizeHost.handler(
      service
        ? ({ input, context, signal }) =>
            service.authorizeHost(input, { ...context, signal: context.stream?.signal ?? signal })
        : notImplemented('integrations.authorizeHost'),
    ),
    revokeHostGrant: os.integrations.revokeHostGrant.handler(
      service
        ? ({ input, context, signal }) =>
            service.revokeHostGrant(input, { ...context, signal: context.stream?.signal ?? signal })
        : notImplemented('integrations.revokeHostGrant'),
    ),
    confirmHostGrantRevoked: os.integrations.confirmHostGrantRevoked.handler(
      service
        ? ({ input, context, signal }) =>
            service.confirmHostGrantRevoked(input, {
              ...context,
              signal: context.stream?.signal ?? signal,
            })
        : notImplemented('integrations.confirmHostGrantRevoked'),
    ),
    checkAccount: os.integrations.checkAccount.handler(
      service
        ? ({ input, context, signal }) =>
            service.checkAccount(input, { ...context, signal: context.stream?.signal ?? signal })
        : notImplemented('integrations.checkAccount'),
    ),
    connectFlow: os.integrations.connectFlow.handler(
      service
        ? ({ input, context, signal }) =>
            service.connectFlow(input, { ...context, signal: context.stream?.signal ?? signal })
        : notImplemented('integrations.connectFlow'),
    ),
  };
}
