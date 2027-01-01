import { CORE_PORT_CHANNEL, type CorePortMessage } from '@koda/contracts/desktop-ipc';

export interface CorePort {
  port: MessagePort;
  clientId: string;
  coreEpoch: number;
}

function isCorePortMessage(data: unknown): data is CorePortMessage {
  const value = data as Partial<CorePortMessage> | null;
  return (
    value?.type === CORE_PORT_CHANNEL &&
    typeof value.clientId === 'string' &&
    typeof value.coreEpoch === 'number'
  );
}

/**
 * Accepts Core ports the preload forwards (L01 §3.1 step 4, L30 §5.1 rule 3): only from this
 * window and this origin. A port from an older Core epoch than the current one is closed.
 * Returns a function that stops listening.
 */
export function listenForCorePorts(target: Window, onPort: (port: CorePort) => void): () => void {
  let epoch = -1;
  const listener = (event: MessageEvent) => {
    if (event.source !== target || event.origin !== target.location.origin) return;
    if (!isCorePortMessage(event.data)) return;
    const [port] = event.ports;
    if (!port) return;
    if (event.data.coreEpoch < epoch) {
      port.close();
      return;
    }
    epoch = event.data.coreEpoch;
    onPort({ port, clientId: event.data.clientId, coreEpoch: event.data.coreEpoch });
  };
  target.addEventListener('message', listener);
  return () => target.removeEventListener('message', listener);
}
