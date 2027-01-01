import { randomBytes } from 'node:crypto';
import { createEventCursors, createWorkEvents } from '../../db';
import type { ConversationsModule, EngineRuns } from '../../engine';
import { sweepAutomationRules } from '../../guardrails';
import type { InboxService } from '../../inbox';
import { listenLoopback } from '../../provider-net';
import type { Providers } from '../../providers';
import type { Secrets } from '../../secrets';
import type { Storage } from '../../storage';
import { createUsageReader } from '../../usage';
import {
  createAutomations,
  type AutomationEngine,
  type AutomationsDeps,
} from '../../work/automations';
import { createListener } from '../../work/listener';
import type { CoveredSigning } from './covered';
import type { M3Area } from './m3';
import { automationEngine } from './m7-automation-engine';
import { automationInbox } from './m7-automation-inbox';
import {
  automationCost,
  automationSecrets,
  automationSettings,
  importedRoutineLists,
  payloadStore,
} from './m7-automation-parts';
import { precheckRunner, type CheckRooms } from './m7-automation-precheck';
import type { Outsiders } from './m7-outsiders';
import { settingOf } from './setting-of';
import type { Kernel } from './types';

/** Automations, routines and the webhook listener over the rest of the Core (L18, M7). */

export interface AutomationParts {
  secrets: Secrets;
  signing: CoveredSigning;
  storage: Storage;
  m3: M3Area;
  /** Where the check of an automation that works on a host runs. */
  roomOnHost: CheckRooms;
  providers: Providers;
  conversations: ConversationsModule['service'];
  runs: EngineRuns;
  inbox: InboxService;
  /** Whether the person looks at a page now (L25 §5.7). */
  viewing(href: string): boolean;
  untrusted: AutomationsDeps['untrusted'];
  /** Other computers that can fire an automation (§5.13). */
  elsewhere?: AutomationsDeps['elsewhere'];
  /** The names of the intake's table (§5.7.1). */
  events: AutomationsDeps['events'];
  outsiders: Outsiders;
  /** How a host starts a run from an installed template (L24b §5.33.2). */
  engine?: ((base: AutomationEngine) => AutomationEngine) | undefined;
  /** Where a relay takes webhooks for this Core, or null (L24 §5.8.1). */
  relayBase(): string | null;
  /** Where a host listens. Its desktop says it (L24b §5.33.5), and no setting. */
  bind?: (() => { port: number; baseUrl: string } | undefined) | undefined;
}

type AgentRow = {
  name: string;
  state: 'active' | 'paused' | 'archived';
  max_run_minutes: number;
};

export function buildAutomations(k: Kernel, parts: AutomationParts) {
  const { db, clock, settings, bus } = k;
  const logger = k.logger.child({ module: 'automations' });
  const agent = db.conn.prepare<[string], AgentRow>(
    'select name, state, max_run_minutes from agents where id = ?',
  );
  const account = db.conn.prepare(
    "select 1 from integration_accounts where id = ? and status = 'connected'",
  );
  const workEvents = createWorkEvents({
    db,
    clock,
    cursors: createEventCursors(k),
    onFeedAppended: (handler) => bus.on('feed.appended', () => handler()),
    warn: (message, fields) => logger.warn(message, fields),
  });
  const reader = createUsageReader({
    db,
    clock,
    timezone: () => {
      const zone = settings.get('timezone');
      return typeof zone === 'string' ? zone : 'auto';
    },
  });

  const listener = createListener({
    listen: listenLoopback,
    settings: {
      port: () =>
        parts.bind ? (parts.bind()?.port ?? null) : settingOf(k, 'automations.webhookPort'),
      baseUrl: () =>
        parts.bind ? (parts.bind()?.baseUrl ?? null) : settingOf(k, 'automations.webhookBaseUrl'),
      relayBase: parts.relayBase,
    },
    failed: (payload) =>
      db.write((tx) => {
        automations.listenerFailed(tx, payload);
      }),
  });

  /** An app without a wake timer answers with an error. The schedule then catches up (§5.4). */
  function wake(at: number | null): Promise<boolean> {
    const bridge = k.ports.hostBridge;
    if (!bridge) return Promise.resolve(false);
    const call =
      at === null
        ? bridge.call('power.cancelWake', {})
        : bridge.call('power.scheduleWake', { at: new Date(at).toISOString() });
    return call.then(
      ({ ok }) => ok,
      () => false,
    );
  }

  const engine = automationEngine(k, {
    ...parts,
    directory: parts.providers.directory,
    locked: () => parts.secrets.vault.state() !== 'unlocked',
  });
  const automations = createAutomations({
    db,
    clock,
    ids: k.ids,
    feed: k.feed,
    publisher: { events: k.events, domainBus: k.domainBus },
    logger,
    settings: automationSettings(k),
    agents: {
      get(id) {
        const row = agent.get(id);
        return row && { name: row.name, state: row.state, maxRunSeconds: row.max_run_minutes * 60 };
      },
    },
    accounts: { connected: (id) => account.get(id) !== undefined },
    events: parts.events,
    killSwitch: parts.m3.safety.killSwitch,
    engine: parts.engine?.(engine) ?? engine,
    secrets: automationSecrets(parts.secrets),
    payloads: payloadStore(parts.storage.blobs),
    precheck: precheckRunner(k, parts),
    cost: (id) => automationCost(reader, id),
    wake,
    listener,
    untrusted: parts.untrusted,
    token: () => randomBytes(32).toString('base64url'),
    workEvents,
    imports: importedRoutineLists,
    ...(parts.elsewhere ? { elsewhere: parts.elsewhere } : {}),
    turnedOn: (id) => notices.resolved(id),
  });
  const notices = automationInbox(k, parts.inbox, workEvents, (href) => parts.viewing(href));

  /** One at a time: two of them would sign the same rows. */
  let sweeping = Promise.resolve();
  const sweepRules = () => {
    sweeping = sweeping.then(async () => {
      // A Core that is given up closes its database without waiting. The next boot sweeps again.
      if (db.conn.open)
        await sweepAutomationRules({ db, logger }, parts.m3.guardrails.policy.rules);
    });
  };
  workEvents.consume({
    name: 'automation-rules',
    events: ['automation.deleted'],
    handle: (_event, tx) => tx.afterCommit(sweepRules),
    rebuild: (tx) => tx.afterCommit(sweepRules),
  });
  const off = [
    parts.secrets.vault.onUnlocked(sweepRules),
    bus.on('power.suspended', automations.suspended),
    bus.on('power.resumed', automations.resumed),
    parts.secrets.vault.onUnlocked(automations.modelsChanged),
    k.domainBus.on('provider.connected', automations.modelsChanged),
    k.domainBus.on('settings.changed', automations.settingsChanged),
  ];

  return {
    service: automations.service,
    accessRow: automations.accessRow,
    adopt: automations.adopt,
    copyRoutines: automations.copyRoutines,
    agentRoutines: automations.agentRoutines,
    /** What the event intake starts runs with, listens on and consumes from. */
    external: automations.external,
    /** How an automation leaves this computer and comes back (§5.13.3). */
    handOver: automations.handOver,
    modelsChanged: automations.modelsChanged,
    /** On a host: what its desktop installed, and the runs of it (L24b §5.33). */
    installed: automations.installed,
    runView: automations.runView,
    runHere: automations.runHere,
    listener,
    workEvents,
    /** For L16's `onAccountRemoving`. */
    accountRemoving: automations.accountRemoving,
    idle: automations.idle,
    start() {
      automations.start();
      workEvents.start();
    },
    async close() {
      for (const stop of off.splice(0)) stop();
      workEvents.stop();
      await automations.stop();
      await sweeping;
    },
  };
}
