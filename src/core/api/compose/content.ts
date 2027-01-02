import { randomBytes } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { Agents } from '../../agents';
import {
  createArtifacts,
  createArtifactFrames,
  type ArtifactDeps,
  type FrameDeps,
} from '../../artifacts';
import { truncateToTokens } from '../../context';
import type { EngineRuns } from '../../engine';
import { KodaError } from '../../kernel';
import type { Secrets } from '../../secrets';
import type { SettingsService } from '../../settings';
import { createKeyedMutex, readValidatedZip, type Storage } from '../../storage';
import { wrapUntrusted } from '../../tools';
import {
  createMediaWorker,
  createUploads,
  officeMime,
  officeType,
  readBlob,
  blobUrl,
  type UploadResources,
} from '../../uploads';
import { artifactAuthority } from './artifact-authority';
import { artifactBridge } from './artifact-bridge';
import { audioWriter, contentVisibility } from './content-access';
import { contentFiles } from './content-files';
import type { CoveredSigning } from './covered';
import { fileHost } from './file-host';
import { machineDenylist } from './guardrails';
import type { Late } from './late';
import type { M3Area } from './m3';
import type { mediaPolicy } from './media-policy';
import type { Kernel } from './types';
import { buildVoice } from './voice';

interface Deps {
  mcpApp?: ReturnType<typeof contentVisibility>['mcpApp'];
  mcpResource?: FrameDeps['mcpResource'];
  arrive?: ReturnType<typeof contentVisibility>['arrive'];
  /** Bytes of a file that an agent made on a host (L14 §5.6). */
  readHost?: NonNullable<ArtifactDeps['hosts']>['read'];
  storage: Storage;
  agents: Late<Agents>;
  secrets: Secrets;
  settings: SettingsService;
  signing: CoveredSigning;
  m3: M3Area;
  models: ReturnType<typeof mediaPolicy>;
  runs: Late<EngineRuns>;
  guarded: Parameters<typeof buildVoice>[1]['guarded'];
}

function artifactAgents(
  { agents, signing, m3 }: Deps,
  visibility: ReturnType<typeof contentVisibility>,
): ArtifactDeps['agents'] {
  const directory = () => agents.get().directory;
  const configuredOutput = (id: string) =>
    signing.effective('agents', id)?.output_dir ? m3.guardrails.outputDir(id) : undefined;
  return {
    ids: () => directory().activeIds(),
    watchable(id) {
      const agent = directory().get(id);
      return !!agent && agent.state !== 'archived';
    },
    name: (id) => directory().get(id)?.name ?? '',
    configuredOutput,
    output(id) {
      const path = configuredOutput(id);
      if (!path) return;
      try {
        return realpathSync.native(path);
      } catch {
        return;
      }
    },
    assertAccess(id, principal, access) {
      if (!visibility.agent(principal, id)) throw new KodaError('artifact.not_found');
      if (access === 'write' && directory().get(id)?.state === 'archived')
        throw new KodaError('agent.archived', { params: { id } });
    },
  };
}

function artifactTaint({ db }: Kernel, { guardrails }: M3Area): ArtifactDeps['taint'] {
  const taint = guardrails.policy.taint;
  const query = db.conn.prepare('SELECT session_id FROM runs WHERE id=?').pluck();
  const session = (id: string) => {
    const value = query.get(id);
    if (typeof value !== 'string') throw new KodaError('run.not_found', { params: { id } });
    return value;
  };
  return {
    tainted: (id) => taint.state(session(id)) === 'tainted',
    markFile(path, sha256, runId) {
      const sessionId = session(runId);
      db.write((tx) => taint.fileWritten({ path, sha256, hostId: null, runId, sessionId }, tx));
    },
  };
}

function testFrames(k: Kernel, root: string): Pick<FrameDeps, 'mcpResource'> {
  if (!__KODA_TEST_HOOKS__ || k.config.flavour !== 'desktop') return {};
  const folder = dirname(root);
  if (!/^koda-e-[a-zA-Z0-9]{6}$/.test(basename(folder)) || basename(root) !== 'data') return {};
  if (k.ports.osUser.homeDir !== join(folder, 'home')) return {};
  return {
    async mcpResource(uri) {
      if (uri !== 'ui://koda-frames-test') return null;
      return {
        html: '<p id="ready">Widget</p>',
        connectDomains: ['https://api.vendor.test'],
        check() {},
      };
    },
  };
}

export function buildContent(k: Kernel, deps: Deps) {
  const { db, clock, feed, ids, events, domainBus, logger } = k;
  const { storage, secrets, settings, runs, m3, models } = deps;
  const { accounting, blobs } = storage;
  const dataDir = realpathSync.native(k.opened.layout.root);
  const files = contentFiles({
    dataDir,
    platform: process.platform,
    denylist: machineDenylist(k),
    review: m3.procs.files.review,
  });
  const media = createMediaWorker({ clock });
  const resources: UploadResources = {
    db,
    feed,
    ids,
    clock,
    dataDir,
    media,
    blobs,
    paths: secrets.paths,
    quota: accounting,
    mutex: createKeyedMutex(),
    readZip: readValidatedZip,
    ...files.upload,
  };
  const visibility = contentVisibility(db);
  if (deps.mcpApp) visibility.mcpApp = deps.mcpApp;
  if (deps.arrive) visibility.arrive = deps.arrive;
  const untrusted = (text: string, source: string) =>
    wrapUntrusted(text, { id: randomBytes(8).toString('hex'), source, origin: null });
  const voice = buildVoice(k, { dataDir, guarded: deps.guarded });
  const uploads = createUploads({
    ...resources,
    visibility,
    provider: models.voice,
    dictation: voice.dictation,
    truncate: truncateToTokens,
    untrusted,
    ...audioWriter(() => runs.get().writer),
    settings: {
      profile: () => settings.profile(),
      changed: () => k.bus.emit('profile.changed', {}),
    },
  });
  const reader = (id: string, limit: number) => readBlob(resources, id, limit);
  const shared = { dataDir, files: files.artifacts, readBlob: reader, accounting, clock, feed };
  const testResource = __KODA_TEST_HOOKS__ ? testFrames(k, dataDir).mcpResource : undefined;
  const frames = createArtifactFrames({
    ...shared,
    random: randomBytes,
    inlinePage: uploads.inlinePage,
    async mcpResource(uri, caller) {
      return (await deps.mcpResource?.(uri, caller)) ?? (await testResource?.(uri, caller)) ?? null;
    },
  });
  const agents = artifactAgents(deps, visibility);
  const artifacts = createArtifacts({
    ...shared,
    db,
    ids,
    events,
    domainBus,
    logger,
    blobs,
    mutex: createKeyedMutex(),
    frames,
    agents,
    authority: artifactAuthority(secrets.bound),
    media: { probe: media.probe, officeMime, officeType },
    bridge: artifactBridge({
      host: k.ports.hostBridge,
      files,
      token: () => ids.ulid(),
      pathOf: (id) => blobs.pathOf(id),
      openUrl: (url) => secrets.openExternal(url, 'link'),
    }),
    download: uploads.download,
    imageUrl: (id) => blobUrl(id, 'display-image'),
    taint: artifactTaint(k, m3),
    ...(deps.readHost ? { hosts: { read: deps.readHost } } : {}),
  });
  const host = fileHost({
    testCodeHome: __KODA_TEST_HOOKS__ ? k.ports.testCodeHome : undefined,
    paths: secrets.paths,
    allowed: files.allowed,
    resolveBlob: uploads.resolve,
    resolveFrame: artifacts.resolveFrame,
    resolveMcp: frames.resolveMcp,
  });
  let closing: Promise<void> | undefined;
  let watching: Promise<void> | undefined;
  let offUnlock: (() => void) | undefined;
  function resumeWatches() {
    const load = secrets.rowMac.unlockLoad();
    void load
      .then(() => {
        if (closing || load !== secrets.rowMac.unlockLoad() || !deps.signing.unlocked()) return;
        for (const id of agents.ids()) artifacts.outputChanged(id);
      })
      .catch(() => logger.warn('artifact watch recovery failed', {}));
  }
  const close = () => {
    offUnlock?.();
    host.clear();
    return (closing ??= Promise.allSettled([
      artifacts.stop().then(() => watching),
      uploads.close(),
      voice.speech.close(),
    ]).then((results) => {
      if (results.some((result) => result.status === 'rejected'))
        logger.warn('content worker shutdown failed', {});
    }));
  };
  const services = {
    app: host.picker(k.ports.hostBridge, () => k.feed.head()),
    uploads: uploads.uploads,
    blobs: uploads.blobs,
    voice: uploads.voice,
    profile: uploads.profile,
    artifacts: artifacts.service,
    frames: artifacts.frames,
  };
  return {
    uploads,
    artifacts,
    services,
    host,
    files,
    agents,
    readBlob: reader,
    resources,
    untrusted,
    async recover() {
      await uploads.recover();
      await voice.speech.start({ resume: !k.config.safeMode });
      if (k.config.safeMode) return;
      offUnlock = secrets.vault.onUnlocked(resumeWatches);
      await secrets.rowMac.unlockLoad();
    },
    /** After the Core is ready, because it looks into the folder of every agent (R5500). */
    watch() {
      if (k.config.safeMode || closing) return;
      watching = artifacts
        .start()
        .catch((error: unknown) => logger.warn('artifact watches not started', { error }));
    },
    close,
  };
}
