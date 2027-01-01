import type { FormAccess } from '../../secrets';
import { authorizeDraft, authorizeReference } from './connection-forms';
import type { McpService } from '../../mcp';
import { type Implementer, notImplemented } from './shared';

export function mcpRoutes(os: Implementer, service?: McpService, forms?: FormAccess) {
  return {
    listServers: os.mcp.listServers.handler(
      service
        ? ({ input, context, signal }) =>
            service.listServers(input, { ...context, signal: context.stream?.signal ?? signal })
        : notImplemented('mcp.listServers'),
    ),
    getServer: os.mcp.getServer.handler(
      service
        ? ({ input, context, signal }) =>
            service.getServer(input, { ...context, signal: context.stream?.signal ?? signal })
        : notImplemented('mcp.getServer'),
    ),
    listTools: os.mcp.listTools.handler(
      service
        ? ({ input, context, signal }) =>
            service.listTools(input, { ...context, signal: context.stream?.signal ?? signal })
        : notImplemented('mcp.listTools'),
    ),
    listResources: os.mcp.listResources.handler(
      service
        ? ({ input, context, signal }) =>
            service.listResources(input, { ...context, signal: context.stream?.signal ?? signal })
        : notImplemented('mcp.listResources'),
    ),
    listPrompts: os.mcp.listPrompts.handler(
      service
        ? ({ input, context, signal }) =>
            service.listPrompts(input, { ...context, signal: context.stream?.signal ?? signal })
        : notImplemented('mcp.listPrompts'),
    ),
    searchRegistry: os.mcp.searchRegistry.handler(
      service
        ? ({ input, context, signal }) =>
            service.searchRegistry(input, { ...context, signal: context.stream?.signal ?? signal })
        : notImplemented('mcp.searchRegistry'),
    ),
    scanImports: os.mcp.scanImports.handler(
      service
        ? ({ input, context, signal }) =>
            service.scanImports(input, { ...context, signal: context.stream?.signal ?? signal })
        : notImplemented('mcp.scanImports'),
    ),
    listRuntimes: os.mcp.listRuntimes.handler(
      service
        ? ({ input, context, signal }) =>
            service.listRuntimes(input, { ...context, signal: context.stream?.signal ?? signal })
        : notImplemented('mcp.listRuntimes'),
    ),
    createServer: os.mcp.createServer.handler(
      service
        ? ({ input, context, signal }) => {
            authorizeDraft(forms, context.clientId, input);
            return service.createServer(input, {
              ...context,
              signal: context.stream?.signal ?? signal,
            });
          }
        : notImplemented('mcp.createServer'),
    ),
    updateServer: os.mcp.updateServer.handler(
      service
        ? ({ input, context, signal }) => {
            authorizeDraft(forms, context.clientId, input.patch, input.id);
            return service.updateServer(input, {
              ...context,
              signal: context.stream?.signal ?? signal,
            });
          }
        : notImplemented('mcp.updateServer'),
    ),
    removeServer: os.mcp.removeServer.handler(
      service
        ? ({ input, context, signal }) =>
            service.removeServer(input, { ...context, signal: context.stream?.signal ?? signal })
        : notImplemented('mcp.removeServer'),
    ),
    consent: os.mcp.consent.handler(
      service
        ? ({ input, context, signal }) =>
            service.consent(input, { ...context, signal: context.stream?.signal ?? signal })
        : notImplemented('mcp.consent'),
    ),
    previewTools: os.mcp.previewTools.handler(
      service
        ? ({ input, context, signal }) =>
            service.previewTools(input, { ...context, signal: context.stream?.signal ?? signal })
        : notImplemented('mcp.previewTools'),
    ),
    setEnabled: os.mcp.setEnabled.handler(
      service
        ? ({ input, context, signal }) =>
            service.setEnabled(input, { ...context, signal: context.stream?.signal ?? signal })
        : notImplemented('mcp.setEnabled'),
    ),
    start: os.mcp.start.handler(
      service
        ? ({ input, context, signal }) =>
            service.start(input, { ...context, signal: context.stream?.signal ?? signal })
        : notImplemented('mcp.start'),
    ),
    stop: os.mcp.stop.handler(
      service
        ? ({ input, context, signal }) =>
            service.stop(input, { ...context, signal: context.stream?.signal ?? signal })
        : notImplemented('mcp.stop'),
    ),
    restart: os.mcp.restart.handler(
      service
        ? ({ input, context, signal }) =>
            service.restart(input, { ...context, signal: context.stream?.signal ?? signal })
        : notImplemented('mcp.restart'),
    ),
    testDraft: os.mcp.testDraft.handler(
      service
        ? ({ input, context, signal }) => {
            authorizeDraft(forms, context.clientId, input.draft);
            return service.testDraft(input, {
              ...context,
              signal: context.stream?.signal ?? signal,
            });
          }
        : notImplemented('mcp.testDraft'),
    ),
    reviewTools: os.mcp.reviewTools.handler(
      service
        ? ({ input, context, signal }) =>
            service.reviewTools(input, { ...context, signal: context.stream?.signal ?? signal })
        : notImplemented('mcp.reviewTools'),
    ),
    setToolEnabled: os.mcp.setToolEnabled.handler(
      service
        ? ({ input, context, signal }) =>
            service.setToolEnabled(input, { ...context, signal: context.stream?.signal ?? signal })
        : notImplemented('mcp.setToolEnabled'),
    ),
    startAuth: os.mcp.startAuth.handler(
      service
        ? ({ input, context, signal }) =>
            service.startAuth(input, { ...context, signal: context.stream?.signal ?? signal })
        : notImplemented('mcp.startAuth'),
    ),
    confirmAuthIssuer: os.mcp.confirmAuthIssuer.handler(
      service
        ? ({ input, context, signal }) =>
            service.confirmAuthIssuer(input, {
              ...context,
              signal: context.stream?.signal ?? signal,
            })
        : notImplemented('mcp.confirmAuthIssuer'),
    ),
    provideAuthClient: os.mcp.provideAuthClient.handler(
      service
        ? ({ input, context, signal }) => {
            authorizeReference(forms, context.clientId, input.secretFormId, {
              kind: 'mcp',
              id: input.flowId,
            });
            return service.provideAuthClient(input, {
              ...context,
              signal: context.stream?.signal ?? signal,
            });
          }
        : notImplemented('mcp.provideAuthClient'),
    ),
    cancelAuth: os.mcp.cancelAuth.handler(
      service
        ? ({ input, context, signal }) =>
            service.cancelAuth(input, { ...context, signal: context.stream?.signal ?? signal })
        : notImplemented('mcp.cancelAuth'),
    ),
    readResource: os.mcp.readResource.handler(
      service
        ? ({ input, context, signal }) =>
            service.readResource(input, { ...context, signal: context.stream?.signal ?? signal })
        : notImplemented('mcp.readResource'),
    ),
    getPrompt: os.mcp.getPrompt.handler(
      service
        ? ({ input, context, signal }) =>
            service.getPrompt(input, { ...context, signal: context.stream?.signal ?? signal })
        : notImplemented('mcp.getPrompt'),
    ),
    applyImport: os.mcp.applyImport.handler(
      service
        ? ({ input, context, signal }) =>
            service.applyImport(input, { ...context, signal: context.stream?.signal ?? signal })
        : notImplemented('mcp.applyImport'),
    ),
    respondElicitation: os.mcp.respondElicitation.handler(
      service
        ? ({ input, context, signal }) =>
            service.respondElicitation(input, {
              ...context,
              signal: context.stream?.signal ?? signal,
            })
        : notImplemented('mcp.respondElicitation'),
    ),
    appAvailable: os.mcp.appAvailable.handler(
      service
        ? ({ input, context, signal }) =>
            service.appAvailable(input, { ...context, signal: context.stream?.signal ?? signal })
        : notImplemented('mcp.appAvailable'),
    ),
    appToolCall: os.mcp.appToolCall.handler(
      service
        ? ({ input, context, signal }) =>
            service.appToolCall(input, { ...context, signal: context.stream?.signal ?? signal })
        : notImplemented('mcp.appToolCall'),
    ),
    installRuntime: os.mcp.installRuntime.handler(
      service
        ? ({ input, context, signal }) =>
            service.installRuntime(input, { ...context, signal: context.stream?.signal ?? signal })
        : notImplemented('mcp.installRuntime'),
    ),
    removeRuntime: os.mcp.removeRuntime.handler(
      service
        ? ({ input, context, signal }) =>
            service.removeRuntime(input, { ...context, signal: context.stream?.signal ?? signal })
        : notImplemented('mcp.removeRuntime'),
    ),
    logs: os.mcp.logs.handler(
      service
        ? ({ input, context, signal }) =>
            service.logs(input, { ...context, signal: context.stream?.signal ?? signal })
        : notImplemented('mcp.logs'),
    ),
    authFlow: os.mcp.authFlow.handler(
      service
        ? ({ input, context, signal }) =>
            service.authFlow(input, { ...context, signal: context.stream?.signal ?? signal })
        : notImplemented('mcp.authFlow'),
    ),
    runtimeJob: os.mcp.runtimeJob.handler(
      service
        ? ({ input, context, signal }) =>
            service.runtimeJob(input, { ...context, signal: context.stream?.signal ?? signal })
        : notImplemented('mcp.runtimeJob'),
    ),
  };
}
