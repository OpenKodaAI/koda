import { randomBytes } from 'node:crypto';
import type { AutomationServices } from '@koda/contracts/rpc/connection-service';
import type { EngineRuns } from '../../engine';
import type { InboxService } from '../../inbox';
import { asKodaError, KodaError } from '../../kernel';
import { createSocketTransport, type SocketTransport } from '../../provider-net';
import { createLanguages } from '../../settings';
import { createBridges, type BridgesDeps } from '../../work/bridges';
import type { DeliveryReceiver } from '../../work/intake';
import type { buildContent } from './content';
import type { CoveredSigning } from './covered';
import type { M3Area } from './m3';
import type { mediaPolicy } from './media-policy';
import type { buildConnections } from './m5-connections';
import { buildExternalDelivery } from './m5-external';
import type { buildAutomations } from './m7-automations';
import { bridgeApi } from './m7-bridge-api';
import { bridgeAccounts, engagedAt, replyFiles, whatsappWebhook } from './m7-bridge-ports';
import type { Outsiders } from './m7-outsiders';
import type { Kernel } from './types';

/** The chat bridges over the rest of the Core (L18 §5.14). */

export interface BridgeParts {
  runs: EngineRuns;
  signing: CoveredSigning;
  inbox: InboxService;
  m3: Pick<M3Area, 'safety'>;
  content: Pick<ReturnType<typeof buildContent>, 'uploads'>;
  voice: Pick<ReturnType<typeof mediaPolicy>['voice'], 'paths'>;
  outsiders: Outsiders;
  connections: Pick<ReturnType<typeof buildConnections>, 'knowledge'>;
  automations: Pick<ReturnType<typeof buildAutomations>, 'listener' | 'workEvents'>;
}

/** In a test build only the sockets that the test gives. */
function sockets(k: Kernel, closed: AbortSignal): Pick<SocketTransport, 'open'> {
  if (__KODA_TEST_HOOKS__)
    return (
      k.overrides.connections?.sockets ?? {
        open: () => Promise.reject(new KodaError('net.unreachable')),
      }
    );
  const { resolver, proxy } = k.ports.network ?? {};
  return createSocketTransport({ clock: k.clock, resolver, proxy }, closed);
}

export function buildBridges(k: Kernel, parts: BridgeParts) {
  const { db, clock } = k;
  const { runs, signing } = parts;
  const { accounts: manager, transport } = parts.connections.knowledge;
  const { killSwitch, budgets } = parts.m3.safety;
  const logger = k.logger.child({ module: 'bridges' });
  const accounts = bridgeAccounts(k);
  const ended = new AbortController();

  const owner = db.conn
    .prepare('select is_owner from bridge_pairings where account_id = ? and external_user_id = ?')
    .pluck();
  const external = buildExternalDelivery(runs, signing, {
    resolve(input) {
      if (input.kind !== 'bridge') return null;
      const paired = owner.get(input.accountId, input.senderId) as number | undefined;
      const agentId = accounts.get(input.accountId)?.agentId;
      return paired === undefined || !agentId
        ? null
        : { agentId, owner: paired === 1, allowed: true };
    },
  });
  const agent = db.conn.prepare<[string], { name: string }>('select name from agents where id = ?');
  const model = (agentId: string) => parts.voice.paths(agentId).transcription ?? undefined;

  const deps: BridgesDeps = {
    db,
    clock,
    logger,
    accounts,
    feed: k.feed,
    publisher: { events: k.events, domainBus: k.domainBus },
    inbox: parts.inbox,
    workEvents: parts.automations.workEvents,
    agents: {
      get(id) {
        const row = agent.get(id);
        return row && { name: row.name, anyone: parts.outsiders.allowed(id) };
      },
    },
    engine: { ...external, disconnect: (tx, id) => external.disconnect(id, tx) },
    engagedAt: () => engagedAt(killSwitch.state().killSwitch, clock.now()),
    unacknowledged: parts.outsiders.unacknowledged,
    attachments: parts.content.uploads.bridge,
    transcriptionModel: model,
    budgetAllows(agentId) {
      const modelId = model(agentId);
      return modelId !== undefined && !budgets.overLimit({ agentId, modelId });
    },
    replyFiles: replyFiles(k),
    api(accountId) {
      const vendor = accounts.get(accountId)?.vendor;
      if (!vendor) throw new KodaError('bridge.not_a_bridge');
      const credential = async (id: string, signal: AbortSignal) =>
        (await manager.nativeContext(id, signal)).token;
      return bridgeApi({ transport, credential }, vendor, accountId);
    },
    sockets: sockets(k, ended.signal),
    webhook: whatsappWebhook(k, parts.automations.listener),
    checkAccount(accountId) {
      const id = accounts.get(accountId)?.vendor;
      if (id)
        Promise.resolve(
          manager.checkAccount({ id, accountId }, { principal: 'system', clientId: 'bridges' }),
        ).catch((error: unknown) =>
          logger.info('account check failed', { code: asKodaError(error).code }),
        );
    },
    locale: createLanguages(k).app,
    randomBytes,
    random: () => randomBytes(4).readUInt32BE() / 2 ** 32,
    onAccounts(changed) {
      const rows = db.conn.prepare(
        `select 1 from change_feed where change_seq > ?
          and topic in ('integration', 'integrations', 'agents') limit 1`,
      );
      let head = k.feed.head();
      return k.bus.on('feed.appended', (event) => {
        const prior = head;
        head = event.head;
        if (rows.get(prior)) queueMicrotask(changed);
      });
    },
  };
  const bridges = createBridges(deps);
  let off: (() => void) | undefined;

  /** What the intake does with the deliveries of WhatsApp. */
  const receiver: DeliveryReceiver = {
    async secret(accountId, signal) {
      const { fields } = await manager.nativeContext(accountId, signal);
      if (!fields?.['appSecret']) throw new KodaError('integrations.account_expired');
      return fields['appSecret'];
    },
    receive: bridges.webhook,
  };
  return {
    service: bridges.service,
    chats: { whatsapp: receiver },
    accountRemoving: bridges.remove,
    idle: bridges.idle,
    start(): void {
      bridges.start();
      off = killSwitch.subscribe((engaged) => {
        if (!engaged) bridges.resume();
      });
    },
    close(): Promise<void> {
      off?.();
      ended.abort();
      return bridges.close();
    },
  };
}

export const bridgeServices = (
  services: AutomationServices,
  bridges: ReturnType<typeof buildBridges>,
): AutomationServices => ({ ...services, bridge: bridges.service });
