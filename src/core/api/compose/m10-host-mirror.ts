import { createReadStream } from 'node:fs';
import type { Readable } from 'node:stream';
import type { HostServices } from '@koda/contracts/rpc/connection-service';
import type { EngineRuns, MirrorArtifacts, MirrorFiles } from '../../engine';
import type { BudgetsDeps, Spend } from '../../guardrails';
import {
  createCommittedSpend,
  createEnvelopeSpend,
  createHostRuns,
  logJob,
  type HostRow,
  type HostRunsDeps,
  type HostRunsModule,
} from '../../hosts';
import { asKodaError, KodaError, type KodaErrorCode } from '../../kernel';
import type { IntegrationHostManager } from '../../integrations';
import type { ProviderNet, Providers } from '../../providers';
import type { Secrets } from '../../secrets';
import type { SyncOwner } from '../../status';
import type { Storage } from '../../storage';
import type { MirroredFiles } from '../../uploads';
import type { UsageLedger } from '../../usage';
import { late } from './late';
import type { DesktopHome } from './m10-home';
import { periodStart } from './m10-limits';
import { bundleParts } from './m10-bundle-parts';
import type { HostComputers } from './m10-computer-there';
import type { HostRunsService } from './m10-host-runs';
import type { HostLinks } from './m10-hosts';
import { desktopInstalls, type DesktopInstalls } from './m10-installs';
import { localModels } from './m10-local-models';
import { runBundles, type RunBundleDeps } from './m10-run-bundle';
import type { HostsArea } from './m7-hosts';
import type { RunnerArea } from './runner';
import type { Kernel } from './types';

/**
 * The runs of this desktop on hosts that have a Core of their own (L24b §4.5, §4.6). The engine is
 * built before the links, so it gets a port that finds the module when it is first used.
 */

const DEFAULT_ON_HOST = 2;

/** What this desktop has promised to its hosts (L24b §5.17). */
export function committedSpend(
  db: Kernel['db'],
  spend: Spend,
): NonNullable<BudgetsDeps['committed']> {
  const given = createCommittedSpend(db, (rootRunId) => spend.spend({ scope: 'run', rootRunId }));
  const alone = createEnvelopeSpend(db);
  const begins = periodStart();
  return ({ period, zone, limitMicroUsd, basis, ...subject }) => {
    const { agentId } = subject;
    const share = { limitMicroUsd, basis, since: begins(period, zone) };
    return given(subject) + alone({ ...share, ...(agentId === undefined ? {} : { agentId }) });
  };
}

/** States in which only `system.v1` of the host has an answer. */
const REFUSALS: Partial<Record<HostRow['core_state'], KodaErrorCode>> = {
  incompatible: 'host.core_incompatible',
  newer_on_host: 'host.core_newer',
};

export function hostMirror(
  k: Kernel,
  blobs: Pick<Storage['blobs'], 'pathOf' | 'info'>,
  computers: Pick<HostComputers, 'mirror' | 'hostsOf' | 'arrived'>,
) {
  const built = late<HostRunsModule>('runs on the Core of a host');
  const port = (): HostRunsModule['port'] => built.get().port;
  const hosts: HostRunsModule['port'] = {
    mirrors: (id) => port().mirrors(id),
    isSupported: (id, command) => port().isSupported(id, command),
    linked: (id) => port().linked(id),
    refusal: (id) => port().refusal(id),
    send: (tx, send) => port().send(tx, send),
    release: (tx, runId) => port().release(tx, runId),
    pendingInputs: (id) => port().pendingInputs(id),
    deleting: (id) => port().deleting(id),
    stop: (tx, runId) => port().stop(tx, runId),
    control: (runId, action) => port().control(runId, action),
    steer: (runId, input) => port().steer(runId, input),
    rewind: (id, input, by) => port().rewind(id, input, by),
    rewound: (tx, id) => port().rewound(tx, id),
    goingBack: (id) => port().goingBack(id),
    checkpoint: (id, messageId) => port().checkpoint(id, messageId),
    delete: (tx, id, messageId) => port().delete(tx, id, messageId),
    react: (id, messageId, reaction) => port().react(id, messageId, reaction),
    continueQueue: (id) => port().continueQueue(id),
    closed: (tx, id, options) => port().closed(tx, id, options),
    shown: (tx, id, messageId) => port().shown(tx, id, messageId),
    moved: (tx, runId, to) => port().moved(tx, runId, to),
    fell: (tx, runId, change) => port().fell(tx, runId, change),
  };
  const hostsOfFile = k.db.conn
    .prepare(
      `select distinct s.host_id from mirror_blobs b join messages m on m.id = b.message_id
         join sessions s on s.id = m.session_id
        where b.blob_id = ? and s.sync_state in ('live', 'behind')`,
    )
    .pluck();
  const agentOf = k.db.conn.prepare('select agent_id from runs where id = ?').pluck();
  const conversation = k.db.conn.prepare('select host_id from conversations where id = ?');
  const waiting = k.db.conn
    .prepare("select exists (select 1 from host_runs where host_id = ? and state = 'outbox')")
    .pluck();
  const jobs = k.db.conn
    .prepare("select target_id from sync_jobs where kind = 'host-log' order by id")
    .pluck();

  return {
    /** An answer to an approval of a host (L24b §4.7). */
    answered: (...answer: Parameters<HostRunsModule['answered']>) =>
      built.get().answered(...answer),
    again: (...what: Parameters<HostRunsModule['again']>) =>
      built.isSet() ? built.get().again(...what) : undefined,
    /** An answer to a question of an agent there (L24b §3.2). */
    reply: (...answer: Parameters<HostRunsModule['reply']>) =>
      built.isSet() ? built.get().reply(...answer) : undefined,
    /** For the engine. */
    link: (files: MirrorFiles, artifacts: MirrorArtifacts) => ({
      ...{ hosts, mirrorFiles: files, mirrorArtifacts: artifacts },
      mirrorComputer: computers.mirror,
    }),

    build(
      deps: Omit<
        RunBundleDeps,
        'files' | 'secrets' | 'net' | 'providers' | 'hostEnv' | 'hostRuntime' | 'blobs'
      > & {
        net: Pick<ProviderNet, 'keyOrigin' | 'checkBaseUrl'>;
        providers: Pick<Providers, 'directory' | 'selection' | 'cooldowns'>;
        secrets: Pick<Secrets, 'store' | 'vault' | 'redactor'>;
        storage: Pick<Storage, 'blobs'>;
        grants: Pick<IntegrationHostManager, 'settle'>;
        knowledge: Parameters<typeof desktopInstalls>[1]['knowledge'];
        files: MirroredFiles;
        engine: EngineRuns;
        links: HostLinks;
        usage: UsageLedger;
        runs: Pick<HostRunsService, 'meet'>;
        titles: RunnerArea['titles'];
      },
    ) {
      const { m3, storage, engine, links } = deps;
      const { rows, cores } = links;
      const { killSwitch } = m3.safety;
      const files: MirroredFiles = {
        ...deps.files,
        arrived(tx, hostId, blobId) {
          computers.arrived(tx, hostId, blobId);
          return deps.files.arrived(tx, hostId, blobId);
        },
      };
      const logger = k.logger.child({ module: 'host-runs' });
      const meet = (hostId: string) => {
        // In safe mode nothing connects by itself.
        if (k.config.safeMode) return;
        // The host says what is wrong, and the run waits.
        deps.runs.meet(hostId).then(
          () => links.useCore(hostId),
          () => undefined,
        );
      };
      const bundleDeps: RunBundleDeps = {
        ...{ ...deps, blobs: storage.blobs },
        hostEnv: (hostId) => rows.find(hostId)?.env ?? [],
        async hostRuntime(hostId, kind) {
          const never = new AbortController().signal;
          await links.runtimeOf(hostId, kind, never).catch((error: unknown) => {
            // The host may have one of its own. If not, the tool says what is missing.
            logger.warn('no managed runtime for the servers of a host', { hostId, kind, error });
          });
        },
      };
      const parts = bundleParts(k, bundleDeps);
      const installed = late<DesktopInstalls>('installs');
      let onOver: NonNullable<HostRunsDeps['over']> = () => undefined;
      let onHalted: NonNullable<HostRunsDeps['halted']> = () => undefined;
      const module = createHostRuns({
        over: (...run) => onOver(...run),
        halted: (...host) => onHalted(...host),
        ...{ db: k.db, clock: k.clock, ids: k.ids, logger, publisher: k },
        ...{ cores, sync: cores.sync, mirrors: engine.mirrors, files, meet },
        blobs: storage.blobs,
        approvals: m3.safety.approvals.copies,
        mirrorUsage: (tx, hostId, rows, options) => deps.usage.mirror(hostId, rows, tx, options),
        budgets: {
          periodCap(rootRunId) {
            const agentId = String(agentOf.get(rootRunId));
            return m3.safety.budgets.remaining({ rootRunId, agentId }).periodTreeMicroUsd;
          },
        },
        bundles: runBundles(k, bundleDeps, parts),
        installs: {
          of: (...install) => installed.get().of(...install),
          worker: (...run) => installed.get().worker(...run),
          ended: (...told) => installed.get().ended(...told),
        },
        local: localModels(deps.net, links),
        hasCore: (hostId) => rows.find(hostId)?.mode === 'remote-core',
        refusal: (hostId) => REFUSALS[rows.find(hostId)?.core_state ?? 'none'],
        concurrency: (hostId) => rows.find(hostId)?.concurrency ?? DEFAULT_ON_HOST,
        killEngaged: () => k.config.safeMode || killSwitch.isEngaged(),
        hostChanged: (hostId) =>
          void k.db.write((tx) =>
            k.feed.append(tx, [{ topic: 'hosts', entityId: hostId, op: 'upsert' }]),
          ),
        raiseTaint: (tx, sessionId, state) =>
          m3.guardrails.policy.taint.raise(sessionId, state, 'host', tx),
        limited({ modelId, credentialRef: ref, resetAt, usageLimit }) {
          const { directory, cooldowns } = deps.providers;
          const connectionId = directory.model(modelId)?.connectionId;
          if (connectionId === undefined || ref === undefined) return;
          const account = directory.credentials(connectionId).find(({ secret }) => secret === ref);
          if (account) cooldowns.note(modelId, account.id, resetAt, usageLimit);
        },
        completed(runId) {
          deps.titles.afterFirstReply(runId).catch((error: unknown) => {
            logger.warn('no title for a conversation on a host', { runId, error });
          });
        },
      });
      built.set(module);
      links.ownSwitch.set(module.ownSwitch);
      killSwitch.reach({ engaged: module.ownSwitch.any, release: module.ownSwitch.release });
      const installs = desktopInstalls(k, {
        ...{ ...bundleDeps, links, storage, parts },
        ...{ runs: module, grants: deps.grants, knowledge: deps.knowledge },
      });
      installed.set(installs);
      links.waitsForCore((hostId) => waiting.get(hostId) === 1);
      links.onLeft((tx, hostId, reason) => {
        module.left(tx, hostId, reason);
        if (reason === 'host_removed') module.forget(tx, hostId);
      });
      const offs = [
        killSwitch.subscribe(() => module.killSwitched()),
        m3.safety.budgets.onChanged(({ scope }) => {
          if (scope !== 'run') module.budgetsChanged();
        }),
        deps.secrets.vault.onUnlocked(() => module.unlocked()),
      ];
      k.bus.on('core.stopping', stop);
      function stop(): void {
        for (const off of offs.splice(0)) off();
        module.stop();
        installs.stop();
      }

      const sync: SyncOwner = {
        kind: 'host-log',
        runNow(ids) {
          const wanted = (jobs.all() as string[]).filter((id) => !ids || ids.includes(logJob(id)));
          for (const hostId of wanted) {
            if (cores.current(hostId)) module.look(hostId);
            else meet(hostId);
            cores.retry(hostId);
          }
          return { started: wanted.length };
        },
      };

      return {
        ...{ start: module.start, stop, sync, poke: module.poke, installs },
        headers: module.headers,
        /** What a run on a host waits for here ends with it (L24b §5.20). */
        onOver: (listener: typeof onOver) => void (onOver = listener),
        onHalted: (listener: typeof onHalted) => void (onHalted = listener),
        /** The Core of a host looks again at its logins, because this desktop found one signed in. */
        async signedIn(hostId: string): Promise<void> {
          try {
            await cores.current(hostId)?.call.hostlink.runtimes.list({});
          } catch (error) {
            // It looks by itself after the next greeting.
            logger.debug('host logins', { hostId, code: asKodaError(error).code });
          }
        },
        /** "Continue" on a conversation whose copy was cut from its host (L24b §5.16). */
        reattach(conversationId: string) {
          const row = conversation.get(conversationId) as { host_id: string | null } | undefined;
          if (!row) throw new KodaError('conversation.not_found', { params: { conversationId } });
          const { host_id: hostId } = row;
          if (hostId === null) throw new KodaError('host.unsupported_operation');
          // A host without a Core gets one for the next message (§4.3).
          const there = rows.find(hostId)?.core_state !== 'none';
          if (port().mirrors(hostId) && there && !cores.current(hostId))
            throw new KodaError(port().refusal(hostId) ?? 'host.offline', { params: { hostId } });
          return k.db.write((tx) => {
            const sessionId = engine.mirrors.reopen(tx, conversationId);
            if (!sessionId) throw new KodaError('host.unsupported_operation');
            return { value: { sessionId }, changeSeq: k.feed.head() };
          });
        },
      };
    },

    /** The bytes of a file that an agent made there (L14 §5.6). */
    async read(hostId: string, blobId: string): Promise<Readable> {
      if (!built.isSet() || !(await built.get().fetch(hostId, blobId)))
        throw new KodaError('host.offline', { params: { hostId } });
      return createReadStream(blobs.pathOf(blobId));
    },

    /** A file that only a host has comes when somebody looks at it (L24b §5.16). */
    async arrive(blobId: string): Promise<void> {
      if (!built.isSet()) return;
      const there = blobs.info(blobId)?.status === 'ok';
      const hosts = hostsOfFile.all(blobId) as string[];
      if (!there) hosts.push(...computers.hostsOf(blobId));
      for (const hostId of new Set(hosts)) await built.get().fetch(hostId, blobId);
    },
  };
}
export type HostMirror = ReturnType<typeof hostMirror>;

/** `hosts.*` with what is about the copies of sessions. */
export function withMirrors(
  services: HostServices,
  mirrored: ReturnType<HostMirror['build']> | undefined,
  home: Pick<DesktopHome, 'resolveDeferred'> | undefined,
  moves: Pick<HostsArea, 'takeOver'> | undefined,
): HostServices {
  const update = services.hosts?.update;
  if (!mirrored || !update) return services;
  return {
    ...services,
    hosts: {
      ...services.hosts,
      async update(input, caller) {
        const answer = await update(input, caller);
        // It may take more runs at once now.
        mirrored.poke();
        return answer;
      },
      ...(home && { resolveDeferred: home.resolveDeferred }),
      ...(moves && {
        takeOverAutomation: ({ automationId }) => Promise.resolve(moves.takeOver(automationId)),
      }),
      reattachMirror: ({ conversationId }) => Promise.resolve(mirrored.reattach(conversationId)),
    },
  };
}
