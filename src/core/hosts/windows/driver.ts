import * as z from 'zod';
import { KodaError, type Clock, type IdGenerator } from '../../kernel';
import { NamespaceSchema, type HostBuilds, type InstallHost } from '../install';
import { newMark } from '../mark';
import type { HostDriver, HostIdentity, HostJob, HostLink } from '../ports';
import { identityOf, Refused } from '../posix/start';
import { runScript, WINDOWS_COMMAND, windowsLine } from '../script';
import { askOnce, createFileQuestions } from './ask';
import { createWindowsBoxes } from './boxes';
import { createWindowsFiles } from './files';
import { plainChannel } from './frames';
import { ensureProgram } from './install';
import { helperTier, scriptTier, type Tier } from './launch';
import { createWindowsNative } from './native';
import { discardWindowsJobs, inspectWindowsJobs, openWindowsHost } from './open-script';
import { placeOf } from './places';
import { createWindowsPrograms } from './programs';
import { createServerFolders } from './servers';
import { openWindowsTerminal } from './terminal';
import { detachOf, traitsOf } from './traits';
import { ask, attached, followed, requestOf, streaming, type WorkDeps } from './work';

/**
 * The driver of a Windows host (L24b §5.30). Both tiers are this driver: only the supervisor that
 * answers it differs, `koda-winsup.exe` or the same work in PowerShell.
 */

export interface WindowsDriverDeps {
  clock: Clock;
  ids: Pick<IdGenerator, 'ulid'>;
  /** What this Koda may bring to the host. Without it the host works with PowerShell alone. */
  builds: Pick<HostBuilds, 'manifest' | 'helper'> | undefined;
}
export interface OpenWindowsOptions {
  open: readonly string[];
  trashDays: number;
  signal: AbortSignal;
}

const SHORT_MS = 30_000;
const OPEN_MS = 60_000;
const INSTALL_MS = 300_000;
const ProcessIdSchema = z.string().regex(/^prc_[0-9A-Za-z]{26}$/);
const IdsSchema = z.array(ProcessIdSchema);
const KilledSchema = z.object({ killed: z.boolean() });
const ProcSchema = z.object({ created: z.number().nullable() });

const keyOf = ({ pgid, startTime }: HostIdentity) => `${pgid} ${startTime}`;

/** Does the first work on a connection, and gives the driver for the rest of it. */
export async function openWindowsDriver(
  link: HostLink,
  deps: WindowsDriverDeps,
  options: OpenWindowsOptions,
): Promise<HostDriver> {
  const { clock } = deps;
  const namespace = NamespaceSchema.parse(link.namespace);
  const script: InstallHost['script'] = (text, use) =>
    runScript(link.exec, WINDOWS_COMMAND, windowsLine(text), use, clock);

  /** The words of a script of Koda, one for each line with the mark. */
  async function words(
    make: (mark: string) => string,
    use: { timeoutMs: number; maxBytes?: number; class?: 'control'; signal?: AbortSignal },
  ): Promise<string[]> {
    const mark = newMark();
    const more = { maxBytes: 1024 * 1024, ...use };
    const text = windowsLine(make(mark));
    const { stdout } = await runScript(link.exec, WINDOWS_COMMAND, text, more, clock);
    return stdout
      .split(/\r?\n/)
      .filter((line) => line.startsWith(mark + ' '))
      .map((line) => line.slice(mark.length + 1));
  }

  const open = IdsSchema.parse(options.open);
  const { trashDays, signal } = options;
  const lines = await words((mark) => openWindowsHost({ mark, namespace, open, trashDays }), {
    ...{ timeoutMs: OPEN_MS, signal },
  });
  const said = (name: string) =>
    lines.find((line) => line.startsWith(name + ' '))?.slice(name.length + 1);
  const failure = said('fail');
  if (failure === 'disk_full') throw new KodaError('host.disk_full');
  if (failure !== undefined)
    throw new KodaError('host.home_denied', { params: { reason: failure } });
  const root = said('at');
  const homeSaid = said('home');
  if (root === undefined || homeSaid === undefined || !lines.includes('done'))
    throw new KodaError('host.unreachable', { detail: 'the first script' });
  const at = placeOf(root);
  const home = placeOf(homeSaid);
  const own = `${at}\\n\\${namespace}`;
  const run = `${own}\\run`;

  /** Found out once for each connection, and no command waits for it a second time. */
  let stays = false;
  /** One attempt for each connection. What cannot be installed leaves the other tier. */
  let choosing: Promise<Tier> | undefined;
  const tier = () => (choosing ??= choose());
  async function program(name: 'kodaWinsup' | 'kodaHook'): Promise<string | undefined> {
    if (!deps.builds) return undefined;
    const host = { namespace, script, upload, root: at, newMark };
    const signal = AbortSignal.timeout(INSTALL_MS);
    return ensureProgram(name, host, deps.builds, signal).catch((error: unknown) => {
      if (error instanceof KodaError && error.code === 'host.offline') throw error;
      return undefined;
    });
  }
  async function choose(): Promise<Tier> {
    const helper = await program('kodaWinsup');
    return helper === undefined ? scriptTier : helperTier(helper);
  }
  /** A host that refuses the one refuses the other, and tier 2 means no program of Koda. */
  let hooking: Promise<string | undefined> | undefined;
  const hook = () =>
    (hooking ??= tier().then(({ name }) => (name === 'winsup' ? program('kodaHook') : undefined)));
  const files = createWindowsFiles(link, createFileQuestions(link, clock, tier), clock);
  const upload: InstallHost['upload'] = (to, body, use) =>
    files.upload(to, body, use.mode, use.signal);

  /** Which job holds a process. The next connection finds it by the files of the job. */
  const jobs = new Map<string, string>();
  const jobOf = (line: string): HostJob | undefined => {
    const [word, id, state, ...rest] = line.split(' ');
    if (word !== 'job' || id === undefined || !ProcessIdSchema.safeParse(id).success) return;
    if (state !== 'exited' && state !== 'alive' && state !== 'lost') return;
    const identity = identityOf(rest.join(' ')) ?? null;
    if (identity) jobs.set(keyOf(identity), id);
    return { id, state, identity };
  };
  const boxes = createWindowsBoxes({ run, words });
  const found = lines.flatMap((line) => jobOf(line) ?? []);

  /** A folder or a program that is not there is the caller's mistake, as on this computer. */
  const refused = (error: unknown): never => {
    throw error instanceof Refused
      ? new KodaError('tool.unavailable', { detail: `host command: ${error.reason}` })
      : error;
  };
  const work = async (): Promise<WorkDeps> => ({ link, clock, tier: await tier(), newMark });
  const programs = createWindowsPrograms({
    ...{ link, run, words, files },
    idOf: (id) => ProcessIdSchema.parse(id),
  });
  const place = (id: string) => ({
    dir: run,
    id: ProcessIdSchema.parse(id),
    job: `${namespace}-${id}`,
  });
  const withSignal = (given: AbortSignal | undefined) => (given ? { signal: given } : {});

  return {
    hostId: link.hostId,
    namespace,
    target: 'win32-x64',
    os: 'windows',
    // The SSH server of Windows gives a command the search path of the user.
    ...{ home, path: null },
    trash: `${own}\\trash`,
    scratch: run,
    files,
    boxes,
    native: {
      ...createWindowsNative({
        ...{ link, clock, tier, files },
        ask: createFileQuestions(link, clock, tier),
      }),
      ...programs.folders,
      servers: createServerFolders(words),
    },
    found,
    hook,
    programs,
    async traits() {
      const now = await work();
      const detach = await detachOf(now, { dir: run, id: deps.ids.ulid(), cwd: home, namespace });
      stays = detach === 'none';
      return traitsOf(now.tier, detach, (await hook()) !== undefined);
    },
    script,
    upload,
    async run(command, { input, ...use }) {
      const words = ['run', '--stream'] as const;
      const begun = await ask(await work(), words, requestOf(command), use).catch(refused);
      return plainChannel(streaming(begun), clock, input);
    },
    async start(id, command, { input, signal: stop }) {
      const now = await work();
      const request = requestOf(command, { ...place(id), follow: true });
      const withLink = () => attached(now, requestOf(command, place(id)), input, stop);
      await boxes.before(id, stop);
      async function leaving() {
        if (input) await files.create(`${run}\\${id}.in`, input, 0o600);
        const use = { class: 'short', ...withSignal(stop) } as const;
        return followed(ask(now, ['detach', 'run'], request, use)).catch((error: unknown) => {
          if (!(error instanceof Refused) || error.reason !== 'not_detachable') throw error;
          stays = true;
          return withLink();
        });
      }
      const follow = await (stays ? withLink() : leaving()).catch(refused);
      jobs.set(keyOf(follow.identity), id);
      return follow;
    },
    async follow(id, from) {
      const request = { ...place(id), ...from };
      try {
        return await followed(ask(await work(), ['follow'], request, { class: 'control' }));
      } catch (error) {
        if (error instanceof Refused) return undefined;
        throw error;
      }
    },
    async inspect(list) {
      if (list.length === 0) return [];
      const ids = IdsSchema.parse(list);
      const use = { timeoutMs: SHORT_MS, class: 'control' } as const;
      const answer = await words((mark) => inspectWindowsJobs(mark, run, ids), use);
      return answer.flatMap((line) => jobOf(line) ?? []);
    },
    async stop(identity, graceMs) {
      const use = { class: 'control', timeoutMs: graceMs + SHORT_MS } as const;
      const process = { pid: identity.pgid, created: identity.startTime };
      const id = jobs.get(keyOf(identity));
      const names = id === undefined ? [...new Set(jobs.values())] : [id];
      const request = {
        ...{ ...process, grace: graceMs, dir: run },
        jobs: names.map((name) => `${namespace}-${name}`),
        ...(id === undefined ? {} : { id }),
      };
      const now = await tier();
      const killed = KilledSchema.safeParse(
        await askOnce(link, clock, now, ['kill'], request, use),
      );
      if (killed.success && killed.data.killed) return true;
      const left = ProcSchema.safeParse(await askOnce(link, clock, now, ['proc'], process, use));
      // It runs, and nothing that this desktop started holds it.
      if (!left.success || left.data.created === identity.startTime)
        throw new KodaError('host.unreachable', { detail: 'a process that does not end' });
      return false;
    },
    async discard(list) {
      if (list.length === 0) return;
      const ids = IdsSchema.parse(list);
      const use = { timeoutMs: SHORT_MS, class: 'control' } as const;
      const once = () => words((mark) => discardWindowsJobs(mark, run, ids), use);
      // A script can end before its work, and something can hold a file for a moment. What still
      // stays goes with the next connection.
      if (!(await once()).includes('done')) await once();
    },
    async pipes(id, command, stop) {
      const now = await work();
      if (command.files) await programs.fill(id, command.files);
      await boxes.before(id, stop);
      const use = { class: 'long', ...withSignal(stop) } as const;
      const request = requestOf(command, place(id));
      const channel = streaming(await ask(now, ['run', '--stream'], request, use).catch(refused));
      // When the link is lost first, the next connection takes the folder away.
      const over = () => void programs.close(id).catch(() => undefined);
      if (command.files) channel.exited.then(over, () => undefined);
      return { ...channel, supervisor: now.tier.name };
    },
    async terminal(id, command, pty, stop) {
      const now = await work();
      const request = requestOf(command, { ...place(id), console: true });
      await boxes.before(id, stop);
      const terminal = await openWindowsTerminal(
        { ...now, files },
        { base: `${run}\\${id}`, request, pty, ...withSignal(stop) },
      ).catch(refused);
      jobs.set(keyOf(terminal.identity), id);
      return terminal;
    },
  };
}
