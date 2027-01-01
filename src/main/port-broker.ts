import { CORE_PORT_CHANNEL } from '@koda/contracts/desktop-ipc';
import type { ClientTarget, CoreChild, SupervisorDeps } from './supervisor-ports';

interface Entry<P> {
  target: ClientTarget<P>;
  clientId?: string;
}

/**
 * The windows that asked for a Core port (L01 §5.4). Each gets its own channel to the Core, again
 * after every restart; a request made while no Core is serving waits for the next `ready`.
 */
export class PortBroker<P> {
  private readonly clients = new Map<number, Entry<P>>();

  constructor(private readonly deps: Pick<SupervisorDeps<P>, 'channel' | 'newClientId'>) {}

  /** `serving` is the Core to attach to now, or `undefined` to wait for the next `ready`. */
  request(target: ClientTarget<P>, serving: CoreChild<P> | undefined, coreEpoch: number): void {
    const entry = this.clients.get(target.id) ?? { target };
    entry.target = target;
    this.clients.set(target.id, entry);
    if (serving) this.hand(entry, serving, coreEpoch);
  }

  clientForWindow(id: number): string | undefined {
    const entry = this.clients.get(id);
    return entry && !entry.target.isGone() ? entry.clientId : undefined;
  }

  forget(id: number, child: CoreChild<P> | undefined): void {
    const entry = this.clients.get(id);
    this.clients.delete(id);
    if (entry?.clientId) child?.post({ type: 'detachClient', clientId: entry.clientId });
  }

  /** A Core became ready: every window gets a fresh port with its epoch. */
  handAll(child: CoreChild<P>, coreEpoch: number): void {
    for (const entry of this.clients.values()) this.hand(entry, child, coreEpoch);
  }

  private hand(entry: Entry<P>, child: CoreChild<P>, coreEpoch: number): void {
    if (entry.target.isGone()) return;
    if (entry.clientId) child.post({ type: 'detachClient', clientId: entry.clientId });
    const clientId = this.deps.newClientId();
    entry.clientId = clientId;
    const { core, client } = this.deps.channel();
    const windowId = entry.target.windowless ? null : entry.target.id;
    child.post({ type: 'attachClient', clientId, windowId, principal: 'local-desktop' }, [core]);
    entry.target.deliver(client, { type: CORE_PORT_CHANNEL, clientId, coreEpoch });
  }
}
