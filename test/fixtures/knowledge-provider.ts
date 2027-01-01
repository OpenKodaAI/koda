import {
  OLLAMA_SHOW,
  defaultRoutes,
  startFakeProviderServer,
  type FakeRoute,
} from '../fake-provider-http';

export const startVisionProvider = (...routes: FakeRoute[]) =>
  startFakeProviderServer([
    (req) =>
      req.path === '/api/show'
        ? {
            status: 200,
            json: { ...OLLAMA_SHOW, capabilities: [...OLLAMA_SHOW.capabilities, 'vision'] },
          }
        : undefined,
    ...routes,
    ...defaultRoutes,
  ]);
