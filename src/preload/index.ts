import { contextBridge, ipcRenderer } from 'electron';
import {
  ANSWER_FLUSH_CHANNEL,
  ANSWER_FLUSHED_CHANNEL,
  CORE_PORT_CHANNEL,
  CORE_PORT_REQUEST_CHANNEL,
  FRAME_MATERIAL_ARGUMENT,
  QUIT_REQUEST_CHANNEL,
  WINDOW_LOOK_CHANNEL,
  type CorePortMessage,
} from '@koda/contracts/desktop-ipc';
import type { KodaBridge } from './api';
import { droppedFiles } from './drop-grants';

/**
 * Hands the Core MessagePort to the page (L01 §3.1 step 4). Ports cannot cross `contextBridge`,
 * so they are forwarded with `window.postMessage` to the page's own origin.
 */
ipcRenderer.on(CORE_PORT_CHANNEL, (event, meta: CorePortMessage) => {
  const message: CorePortMessage = {
    type: CORE_PORT_CHANNEL,
    clientId: meta.clientId,
    coreEpoch: meta.coreEpoch,
  };
  window.postMessage(message, window.location.origin, event.ports);
});

// Main transfers a fresh reply port for each attempt. An old completion cannot
// acknowledge a later close, and the page receives no IPC primitive.
let flush: (() => Promise<boolean>) | undefined;
ipcRenderer.on(ANSWER_FLUSH_CHANNEL, async (event) => {
  const reply = event.ports[0];
  if (!reply) return;
  try {
    // Before renderer startup there is no answer the person could already have made.
    reply.postMessage(!flush || (await flush()) ? ANSWER_FLUSHED_CHANNEL : null);
  } catch {
    // Anything but the acknowledgement leaves the window open.
    reply.postMessage(null);
  } finally {
    reply.close();
  }
});

const bridge: KodaBridge = {
  platform: process.platform,
  grantDroppedFiles: droppedFiles(),
  requestPort: () => ipcRenderer.send(CORE_PORT_REQUEST_CHANNEL),
  quit: () => ipcRenderer.send(QUIT_REQUEST_CHANNEL),
  frameMaterial: process.argv.includes(FRAME_MATERIAL_ARGUMENT),
  setLook: (look) => ipcRenderer.send(WINDOW_LOOK_CHANNEL, look),
  onAnswerFlush: (handler) => {
    flush = handler;
  },
};

contextBridge.exposeInMainWorld('koda', bridge);
