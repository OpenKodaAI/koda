import { createORPCClient, type ClientLink } from '@orpc/client';
import { RPCLink } from '@orpc/client/message-port';
import type { KodaClient } from '@koda/contracts/rpc';
import { GuardedLink } from './guarded-link';
import { listenForCorePorts, type CorePort } from './port-listener';
import { Emitter, realTimers, type LinkEvent, type Timers, type Transport } from './types';

/** Builds the oRPC link for one port; injectable so tests can use a fake link. */
export type PortLinkFactory = (port: MessagePort) => ClientLink<Record<never, never>>;

const messagePortLink: PortLinkFactory = (port) => new RPCLink({ port });

export interface IpcTransportOptions {
  target: Window;
  requestPort: () => void;
  timers?: Timers;
  linkFor?: PortLinkFactory;
}

/**
 * The desktop `ipc` transport (L30 §5.1): the Core's `MessagePort` from main (L01 §3.1), behind
 * a `GuardedLink`. The port with the largest `coreEpoch` wins (older ones are closed by the
 * listener); when the current port closes (renderer reload, Core restart) every pending call
 * rejects `core.unavailable` and new calls wait for the next port.
 */
export function createIpcTransport(options: IpcTransportOptions): Transport {
  const link = new GuardedLink(options.timers ?? realTimers);
  const events = new Emitter<LinkEvent>();
  const linkFor = options.linkFor ?? messagePortLink;
  let currentPort: MessagePort | undefined;

  const accept = ({ port, coreEpoch }: CorePort) => {
    const previous = currentPort;
    currentPort = port;
    if (previous) {
      link.detach('replaced');
      events.emit({ type: 'close' });
      previous.close();
    }
    port.addEventListener('close', () => {
      if (currentPort !== port) return;
      currentPort = undefined;
      // Order matters: the data layer must see the drop before the pending calls reject, so a
      // command failing here is `unconfirmed`, not rolled back (L30 §4.2).
      events.emit({ type: 'close' });
      link.detach();
    });
    port.start();
    link.attach(linkFor(port));
    events.emit({ type: 'open', coreEpoch });
  };

  const stop = listenForCorePorts(options.target, accept);
  const client: KodaClient = createORPCClient(link);
  options.requestPort();

  return {
    kind: 'ipc',
    client,
    onLink: (listener) => events.on(listener),
    isOpen: () => link.isOpen(),
    reconnect: () => options.requestPort(),
    dispose: () => {
      stop();
      currentPort?.close();
      link.detach();
    },
  };
}
