import { Readable } from 'node:stream';
import { KodaError, type IdGenerator } from '../../kernel';
import { installBoot, removeBootScript } from './boot';
import { createCoreInstall } from './core-install';
import { createHelperInstall } from './helper-install';
import { createRuntimeInstall } from './runtime-install';
import { isPortable } from './portable';
import type { HostBuilds, HostInstaller, InstallHost, InstallStep } from './ports';
import { start } from './run-scripts';
import { isWindows, scriptsOf } from './scripts';
import { answerOf, NamespaceSchema, PortSchema, VersionSchema, type Reason } from './shell';
import { createWindowsHelpers } from './windows/helpers';
import { createWindowsStart } from './windows/start-core';

const MINUTE = 60_000;

export interface InstallerDeps {
  builds: HostBuilds;
  ids: Pick<IdGenerator, 'ulid'>;
}

/** Without a target it is any POSIX host. */
type ScriptHost = Pick<InstallHost, 'script'> & Partial<Pick<InstallHost, 'target'>>;
type RemovalHost = ScriptHost & Pick<InstallHost, 'namespace'>;

/** Runs one step on the host. The words are what the script answered after `ok`. */
export type RunStep = (
  host: ScriptHost,
  step: InstallStep,
  script: string,
  signal: AbortSignal,
  options?: { minutes?: number; except?: readonly Reason[]; look?: boolean },
) => Promise<{ words: string } | { reason: Reason }>;

export const failed = (step: InstallStep, reason: Reason | 'signature' | 'no_answer') =>
  reason === 'disk_full'
    ? new KodaError('host.disk_full')
    : new KodaError('host.install_failed', { params: { step, reason } });

const createRunStep =
  (ids: InstallerDeps['ids']): RunStep =>
  async (host, step, script, signal, { minutes = 1, except = [], look } = {}) => {
    signal.throwIfAborted();
    const mark = 'koda-' + ids.ulid();
    const result = await host.script(scriptsOf(host).wrap(mark, script, look), {
      timeoutMs: minutes * MINUTE,
      signal,
    });
    const answer = answerOf(result.stdout, mark);
    if (!answer) throw failed(step, 'no_answer');
    if (answer.ok) return { words: answer.words };
    if (except.includes(answer.reason)) return { reason: answer.reason };
    throw failed(step, answer.reason);
  };

/** Takes Koda off a host. It needs no file of this version, so any host will do (§5.23). */
export function createHostRemoval({ ids }: Pick<InstallerDeps, 'ids'>) {
  const run = createRunStep(ids);
  const pruneCores = async (host: ScriptHost, signal: AbortSignal) => {
    const answer = await run(host, 'inspect', scriptsOf(host).prune, signal, { minutes: 5 });
    return { removed: 'words' in answer ? answer.words.split(' ').filter(Boolean) : [] };
  };
  const removeBoot = async (host: RemovalHost, signal: AbortSignal): Promise<void> => {
    await run(host, 'boot', removeBootScript(isWindows(host), host.namespace), signal);
  };
  return {
    pruneCores,
    removeBoot,
    /** Whether Koda put a Core of this desktop on this host. Nothing is made for the question. */
    async isThere(host: RemovalHost, signal: AbortSignal): Promise<boolean> {
      const script = scriptsOf(host).isThere(NamespaceSchema.parse(host.namespace));
      const answer = await run(host, 'inspect', script, signal, { look: true });
      if ('words' in answer && answer.words === 'there') return true;
      if ('words' in answer && answer.words === 'absent') return false;
      throw failed('inspect', 'no_answer');
    },
    async stopCore(host: RemovalHost, signal: AbortSignal): Promise<{ running: boolean }> {
      const script = scriptsOf(host).stop(NamespaceSchema.parse(host.namespace));
      const answer = await run(host, 'stop', script, signal);
      return { running: 'words' in answer && answer.words === 'stopped' };
    },
    /** `gone`: the folder of this desktop is deleted. What desktops share may still stay. */
    async removeNamespace(
      host: RemovalHost,
      signal: AbortSignal,
      gone?: () => void,
    ): Promise<{ last: boolean }> {
      const script = scriptsOf(host).remove(NamespaceSchema.parse(host.namespace));
      const answer = await run(host, 'remove', script, signal, { minutes: 5 });
      gone?.();
      if ('words' in answer && answer.words === 'last') return { last: true };
      await pruneCores(host, signal);
      await run(host, 'remove', scriptsOf(host).pruneRuntimes, signal, { minutes: 5 });
      return { last: false };
    },
  };
}

/** The installer of L24b §5.13. What differs on Windows is in `./windows` (§5.30). */
export function createHostInstaller(deps: InstallerDeps): HostInstaller {
  const run = createRunStep(deps.ids);
  const removal = createHostRemoval(deps);
  const core = createCoreInstall(deps, run);
  const helpers = createHelperInstall(deps, run);
  const runtimes = createRuntimeInstall(deps, run);
  const onWindows = createWindowsHelpers(deps, run);
  const startOnWindows = createWindowsStart(deps, run);
  return {
    async ensureCore(host, version, options) {
      return core(checked(host), VersionSchema.parse(version), options);
    },
    async ensureHelper(host, name, signal) {
      return isWindows(host)
        ? onWindows(checked(host), name, signal)
        : helpers(checked(host), name, signal);
    },
    ensureRuntime: async (host, ...rest) => runtimes.ensureRuntime(checked(host), ...rest),
    claimRuntimes: async (host, ...rest) => runtimes.claimRuntimes(checked(host), ...rest),
    async startCore(host, version, { signal, loopback, other = false, path = null }) {
      checked(host);
      const sha256 = other ? undefined : bundleOf(deps.builds, host).sha256;
      const known = VersionSchema.parse(version);
      if (isWindows(host)) return startOnWindows(host, known, sha256, signal);
      const script = start(host.namespace, known, sha256, { loopback, path });
      const answer = await run(host, 'start', script, signal, { except: ['newer'] });
      if ('reason' in answer) throw new KodaError('host.core_newer');
    },
    async placeKey(host, key, signal) {
      const { namespace } = checked(host);
      const scripts = scriptsOf(host);
      const answer = await run(host, 'place', scripts.keyFolder(namespace), signal);
      const folder = scripts.path.safeParse('words' in answer ? answer.words : '');
      if (!folder.success) throw failed('place', 'home');
      const temporary = 'link.key.tmp-' + deps.ids.ulid();
      const body = Readable.from([Buffer.from(key)]);
      await host.upload(folder.data + scripts.separator + temporary, body, { mode: 0o600, signal });
      await run(host, 'place', scripts.key(namespace, temporary), signal);
    },
    async runsOnOwnNode(host, signal) {
      if (host.target !== 'portable') return false;
      const answer = await run(host, 'inspect', isPortable(checked(host).namespace), signal);
      return 'words' in answer && answer.words === 'yes';
    },
    async recorded(host, signal) {
      const answer = await run(
        host,
        'inspect',
        scriptsOf(host).recorded(checked(host).namespace),
        signal,
      );
      const [current, previous] = ('words' in answer ? answer.words : '')
        .split(' ')
        .map((word) => VersionSchema.safeParse(word).data);
      return { ...(current ? { current } : {}), ...(previous ? { previous } : {}) };
    },
    async corePort(host, signal) {
      const answer = await run(
        host,
        'inspect',
        scriptsOf(host).port(checked(host).namespace),
        signal,
      );
      const port = PortSchema.safeParse('words' in answer ? answer.words : undefined);
      return port.success ? port.data : undefined;
    },
    stopCore: async (host, signal) => removal.stopCore(checked(host), signal),
    async recordVersion(host, version, signal) {
      const temporary = 'core-version.tmp-' + deps.ids.ulid();
      const known = VersionSchema.parse(version);
      const script = scriptsOf(host).record(checked(host).namespace, known, temporary);
      await run(host, 'place', script, signal);
    },
    installBoot: (host, place, signal) => installBoot(run, checked(host), place, signal),
    removeBoot: (host, signal) => removal.removeBoot(checked(host), signal),
    pruneCores: (host, signal) => removal.pruneCores(checked(host), signal),
    removeNamespace: (host, signal) => removal.removeNamespace(checked(host), signal),
  };
}

function checked(host: InstallHost): InstallHost {
  NamespaceSchema.parse(host.namespace);
  return host;
}

export function bundleOf(builds: HostBuilds, host: InstallHost) {
  const bundle = builds.manifest.coreBundles[host.target];
  if (!bundle)
    throw new KodaError('host.unsupported_platform', { params: { target: host.target } });
  return bundle;
}
