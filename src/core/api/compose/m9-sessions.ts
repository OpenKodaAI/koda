import { publishEvent } from '../../db';
import {
  createFrameEncoder,
  createFrameStore,
  createLiveView,
  createSessions,
  declareComputer,
  recoverSessions,
  sessionBrowser,
  type AddressOf,
  type MaskOf,
  type ActionFacts,
  type DesktopPlatform,
  type SessionDeps,
  type SessionService,
  type SessionRecords,
} from '../../computer';
import { MAIN_TO_CORE_CALLS } from '@koda/contracts/host-bridge';
import type { EventPayload } from '@koda/contracts/events';
import type { ComputerServices } from '@koda/contracts/rpc/connection-service';
import { SETTINGS_REGISTRY, type SettingKey, type SettingValue } from '@koda/contracts/settings';
import type { EngineRuns } from '../../engine';
import { KodaError } from '../../kernel';
import type { ProviderDirectory } from '../../providers';
import type { Storage } from '../../storage';
import { releaseActionPictures } from '../../uploads';
import type { M3Area } from './m3';
import type { BrowserArea } from './m9-browser';
import { sessionCard } from './m9-session-card';
import { clickCheck } from './m9-session-clicks';
import { createComputerQueue, type ComputerQueue } from './m9-session-queue';
import { sessionRuns } from './m9-session-runs';
import { sessionServices } from './m9-session-services';
import { createStartApproval } from './m9-session-start';
import { watchRuns } from './m9-session-watch';
import type { HostDesks } from './m10-computer-desks';
import type { HostComputers } from './m10-computer-there';
import type { RunnerArea } from './runner';
import type { Kernel } from './types';

const DAY_MS = 24 * 3_600_000;

/** The computer sessions with their pictures (L23 §4.1, §5.3 to §5.8, §5.10). */
export interface SessionsArea {
  sessions: SessionService;
  /** What L09 reads before a call of a computer tool. */
  facts: ActionFacts;
  queue: ComputerQueue;
  show: SessionRecords['show'];
  services: { computer: NonNullable<ComputerServices['computer']> };
  /** `computer.stopped` of main: the driver is dead already (L23 §5.7). */
  stopped(params: unknown): Promise<{ stopped: number }>;
  /** Read by L09 before an answer at this computer counts (L23 §5.7). */
  clickedByPerson(clickAt: number | undefined): Promise<boolean>;
  /** A desktop session lives. */
  controlling(): boolean;
  /** Before the recovery of the engine. */
  recover(): void;
  start(): void;
  close(mode?: 'close' | 'abandon'): Promise<void>;
}

export interface SessionsAreaDeps {
  m3: Pick<M3Area, 'guardrails' | 'safety'>;
  engine: Pick<EngineRuns, 'transitions' | 'log' | 'writer'>;
  runner: { driver: Pick<RunnerArea['driver'], 'messageOf' | 'untilRunning'> };
  storage: Pick<Storage, 'blobs'>;
  directory: Pick<ProviderDirectory, 'model'>;
  browser: Pick<BrowserArea, 'engine' | 'profiles' | 'status' | 'services'>;
  /** Main's half (L23 §5.4). Absent: this Core has no screen. */
  desktop?: DesktopPlatform | undefined;
  /** The screen of a host without a Core (L23 §5.11). */
  desks?: Pick<HostDesks, 'of'>;
  /** Fields with a secret of the vault, which no picture shows (L23 §5.9). */
  maskOf?: MaskOf;
  addressOf?: AddressOf;
  /** The sessions of hosts, whose pictures come when somebody looks at them (L24b §5.16). */
  there?: Pick<HostComputers, 'has'> | undefined;
  /** Tests only. */
  workerPath?: string;
}

export function buildSessions(k: Kernel, deps: SessionsAreaDeps): SessionsArea {
  const { m3, engine, runner, browser, desktop } = deps;
  const logger = k.logger.child({ module: 'computer' });
  const read = sessionSettings(k);
  const parts = sessionRuns(k, { m3, engine });
  const queue = createComputerQueue(k, { engine, runner, runs: parts });
  const retentionDays = read('computer.frames.retentionDays');
  const frames = createFrameStore({
    db: k.db,
    clock: k.clock,
    blobs: deps.storage.blobs,
    encoder: createFrameEncoder({
      clock: k.clock,
      ...(deps.workerPath ? { workerPath: deps.workerPath } : {}),
    }),
    retentionDays,
  });
  const nameOf = k.db.conn
    .prepare<[string], string>('SELECT name FROM agents WHERE id = ?')
    .pluck();
  const modelOf = k.db.conn
    .prepare<[string], string | null>('SELECT model_id FROM runs WHERE id = ?')
    .pluck();
  const records = sessionRecords(k, engine, runner.driver.messageOf);
  const common: Pick<SessionDeps, 'db' | 'feed' | 'clock' | 'records'> = {
    db: k.db,
    feed: k.feed,
    clock: k.clock,
    records,
  };
  const sessions = createSessions({
    ...common,
    ids: k.ids,
    logger,
    runs: parts.runs,
    frames,
    browser: sessionBrowser(browser, deps.maskOf, deps.addressOf),
    ...(desktop ? { desktop } : {}),
    ...(deps.desks ? { desktopOn: deps.desks.of } : {}),
    approval: createStartApproval(k, { m3, runner, runs: parts }),
    settings: {
      desktopEnabled: read('computer.desktop.enabled'),
      desktopMaxMinutes: read('computer.desktop.maxSessionMinutes'),
      desktopMaxActions: read('computer.desktop.maxActions'),
      typeDelayMs: read('computer.desktop.typeDelayMs'),
      browserMaxMinutes: read('computer.browser.maxSessionMinutes'),
      takeOverMinutes: read('computer.browser.takeOverMinutes'),
    },
    pictureFor(runId) {
      const model = modelOf.get(runId);
      return declareComputer(model ? deps.directory.model(model)?.profile : undefined);
    },
    agentName: (agentId) => nameOf.get(agentId) ?? '',
  });
  const live = createLiveView({ clock: k.clock, machine: sessions.machine, frames });

  const offs = [
    watchRuns(k, sessions, parts),
    m3.safety.killSwitch.subscribe((engaged) => {
      if (engaged) void sessions.endAll('stopped_by_user');
    }),
    browser.engine.onFree(() => queue.free('browser')),
  ];
  sessions.onScreenFree(() => queue.free('desktop'));

  let daily: (() => void) | undefined;
  const upkeep = () => {
    try {
      frames.releaseExpired();
      // The model got a copy of the picture, and the chat shows that one. 0 keeps both.
      const days = retentionDays();
      if (days > 0) releaseActionPictures(k.db, k.clock.now() - days * DAY_MS);
    } catch (error) {
      logger.warn('computer.retention_failed', { error });
    }
    daily = k.clock.setTimer(DAY_MS, upkeep);
  };

  return {
    ...{ sessions, show: records.show },
    facts: sessions.facts,
    queue,
    services: {
      computer: {
        ...browser.services.computer,
        ...sessionServices(k, {
          sessions,
          frames: { kept: (id, picture) => deps.there?.has(id) || frames.kept(id, picture) },
          live,
          desktop,
          enabled: read('computer.desktop.enabled'),
          browser: browser.status,
        }),
      },
    },
    async stopped(params) {
      // Whatever main says, a stop stops. Only the reason depends on it.
      const parsed = MAIN_TO_CORE_CALLS['computer.stopped'].params.safeParse(params);
      const byHotkey = parsed.success && parsed.data.by === 'hotkey';
      return { stopped: await sessions.endAll(byHotkey ? 'hotkey' : 'stopped_by_user') };
    },
    clickedByPerson: clickCheck(k, { sessions, host: desktop?.host }),
    controlling: () => sessions.live().some(({ kind }) => kind === 'desktop'),
    recover() {
      recoverSessions({ ...common, settle: parts.settle });
      queue.recover();
    },
    start: upkeep,
    async close(mode = 'close') {
      daily?.();
      for (const off of offs) off();
      if (mode === 'close') await sessions.close();
      else sessions.abandon();
      await frames.close();
    },
  };
}

function sessionRecords(
  k: Kernel,
  engine: Pick<EngineRuns, 'log' | 'writer'>,
  messageOf: RunnerArea['driver']['messageOf'],
): SessionRecords {
  return {
    show: sessionCard(k, { engine, messageOf }),
    log(tx, { runId, sessionId, stepId }, type, principal, payload) {
      // The log parses the payload with the schema of its type.
      engine.log.append(tx, sessionId, { type, principal, runId, stepId, payload } as never);
    },
    publish(tx, name, principal, payload, runId) {
      const entity = runId === null ? undefined : { entityKind: 'run', entityId: runId, runId };
      publishEvent(k, tx, name, principal, payload as EventPayload<typeof name>, entity);
    },
  };
}

type ComputerKey = Extract<SettingKey, `computer.${string}`>;

/** The settings table with the defaults of L26, because an action cannot wait for a promise. */
function sessionSettings({ settings }: Pick<Kernel, 'settings'>) {
  return <K extends ComputerKey>(key: K) =>
    (): SettingValue<K> => {
      const { schema, default: preset } = SETTINGS_REGISTRY[key];
      const stored = schema.safeParse(settings.get(key));
      if (stored.success) return stored.data as SettingValue<K>;
      if (!('value' in preset)) throw new KodaError('core.internal', { detail: `default ${key}` });
      return preset.value as SettingValue<K>;
    };
}
