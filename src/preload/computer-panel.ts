import { createORPCClient } from '@orpc/client';
import { RPCLink } from '@orpc/client/message-port';
import { CORE_PORT_CHANNEL } from '@koda/contracts/desktop-ipc';
import type { KodaClient } from '@koda/contracts/rpc';
import { ipcRenderer } from 'electron';
import { createPanelView } from './computer-panel-view';

/** The channels of `src/main/computer/surface.ts`. */
const APPROVALS = 'koda:panel-approvals';
const HEIGHT = 'koda:panel-height';
const WORDS = 'koda:panel-words';

/**
 * The approval panel of a desktop session (L23 §5.7): a client of the Core as `local-desktop`
 * that reads and answers approvals and does nothing else. Its page has no script.
 */
let client: KodaClient | undefined;
let waiting: ((ready: KodaClient) => void)[] = [];

const core = () =>
  client
    ? Promise.resolve(client)
    : new Promise<KodaClient>((resolve) => void waiting.push(resolve));

/** The page has no body yet when this script starts. Main sends after the page has loaded. */
let view: ReturnType<typeof createPanelView> | undefined;
const open = () =>
  createPanelView({
    root: document.body,
    words: (wanted) => ipcRenderer.invoke(WORDS, wanted) as Promise<(string | null)[]>,
    approval: async (approvalId) =>
      (await core()).approvals.get({ approvalId: approvalId as `apr_${string}` }),
    answer: async (approvalId, answer, clickAt) =>
      (await core()).approvals.answer({
        approvalId: approvalId as `apr_${string}`,
        answer,
        clickAt,
      }),
    height: (px) => ipcRenderer.send(HEIGHT, px),
    now: () => ({ epoch: Date.now(), monotonic: performance.now() }),
  });

// Again after each start of the Core.
ipcRenderer.on(CORE_PORT_CHANNEL, (event) => {
  const [port] = event.ports;
  if (!port) return;
  port.start();
  client = createORPCClient(new RPCLink({ port }));
  for (const ready of waiting) ready(client);
  waiting = [];
  void view?.redraw();
});

ipcRenderer.on(APPROVALS, (_event, next: { ids: string[]; agentName: string }) => {
  view ??= open();
  void view.show(next);
});
