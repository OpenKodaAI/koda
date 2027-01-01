import { posix } from 'node:path';
import * as z from 'zod';
import { KodaError, type Clock, type IdGenerator } from '../../kernel';
import { createHostBoxes } from '../agentless/boxes';
import {
  HostPathSchema,
  compiledFor,
  hostTargetOf,
  NamespaceSchema,
  q,
  type HelperName,
  type InstallHost,
} from '../install';
import { newMark } from '../mark';
import type { HostDriver, HostJob, HostLink } from '../ports';
import { POSIX_COMMAND, runScript, TERMINAL_COMMAND } from '../script';
import { createHostFiles } from './files';
import * as jobs from './job-scripts';
import { startPipes, startTerminal, TERMINAL_SUPERVISOR } from './live-scripts';
import { openHost } from './open-script';
import { createHostPrograms, FileNameSchema } from './programs';
import { begin, identityOf, listening, Refused } from './start';

/** The driver of a POSIX host (L24b §5.5, §5.6): fixed commands, and everything else on their input. */

export interface PosixDriverDeps {
  clock: Clock;
  ids: Pick<IdGenerator, 'ulid'>;
  /** Puts a helper on the host. Undefined where it cannot run. */
  helper(host: InstallHost, name: HelperName, signal: AbortSignal): Promise<string | undefined>;
  /** The program that keeps pipes where the helper cannot run (L24b §5.6, tier 2). */
  streamSupervisor: string | undefined;
}

export interface OpenOptions {
  /** Jobs that Koda has not seen the end of. */
  open: readonly string[];
  /** For how long deleted files stay. */
  trashDays: number;
  signal: AbortSignal;
}

const SHORT_MS = 30_000;
const OPEN_MS = 60_000;
/** A process id and its start time come from the file that the supervisor writes. */
const IDENTITY_TRIES = 100;

const ProcessIdSchema = z.string().regex(/^prc_[0-9A-Za-z]{26}$/);

/** Does the first work on a connection, and gives the driver for the rest of it. */
export async function openPosixDriver(
  link: HostLink,
  deps: PosixDriverDeps,
  options: OpenOptions,
): Promise<HostDriver> {
  const { clock } = deps;
  const namespace = NamespaceSchema.parse(link.namespace);

  /** Runs a script of Koda and gives its words, one for each line with the mark. */
  async function ask(
    make: (mark: string) => string,
    use: { timeoutMs?: number; class?: 'control' | 'short'; signal?: AbortSignal } = {},
  ): Promise<string[]> {
    const mark = newMark();
    const { timeoutMs = SHORT_MS } = use;
    const result = await runScript(
      link.exec,
      POSIX_COMMAND,
      make(mark),
      { ...use, timeoutMs },
      clock,
    );
    return `${result.stdout}\n${result.stderr}`
      .split('\n')
      .filter((line) => line.startsWith(mark + ' '))
      .map((line) => line.slice(mark.length + 1));
  }

  const now = clock.now();
  const ids = z.array(ProcessIdSchema).parse(options.open);
  const lines = await ask((mark) => openHost({ ...options, mark, namespace, open: ids, now }), {
    timeoutMs: OPEN_MS,
    signal: options.signal,
  });
  const said = (name: string) =>
    lines.find((line) => line.startsWith(name + ' '))?.slice(name.length + 1);
  const failure = said('fail');
  if (failure === 'disk_full') throw new KodaError('host.disk_full');
  if (failure !== undefined)
    throw new KodaError('host.home_denied', { params: { reason: failure } });
  const at = HostPathSchema.safeParse(said('at'));
  const home = HostPathSchema.safeParse(said('home'));
  const system = said('os');
  if (!at.success || !home.success || !system || !lines.includes('done'))
    throw new KodaError('host.unreachable', { detail: 'the first script' });

  const os = system.toLowerCase();
  const path = said('path');
  const own = `${at.data}/n/${namespace}`;
  const run = `${own}/run`;
  const place: jobs.PosixPlace = { os, path: path?.startsWith('/') ? path : null, run };
  const target = hostTargetOf(system, said('arch') ?? '', said('libc') !== '');

  const files = createHostFiles(
    link,
    {
      async replace(from, to) {
        const [answer] = await ask(
          (mark) => `mv -f -- ${q(from)} ${q(to)} < /dev/null && printf '%s ok\\n' ${q(mark)}\n`,
        );
        if (answer !== 'ok') throw Object.assign(new Error('EIO'), { code: 'EIO' });
      },
      async isFull(folder, bytes) {
        const [free] = await ask(
          (mark) =>
            `printf '%s %s\\n' ${q(mark)} "$(df -Pk -- ${q(folder)} | awk 'NR == 2 { print $4 }')"\n`,
        );
        return /^\d+$/.test(free ?? '') && Number(free) * 1_024 < bytes;
      },
    },
    clock,
  );
  const script: InstallHost['script'] = (text, use) =>
    runScript(link.exec, POSIX_COMMAND, text, use, clock);
  const upload: InstallHost['upload'] = (to, body, use) =>
    files.upload(to, body, use.mode, use.signal);

  const helpers = new Map<HelperName, Promise<string | undefined>>();
  const compiled = compiledFor(target);
  /** One attempt for each connection. */
  function helper(name: HelperName): Promise<string | undefined> {
    const known = helpers.get(name);
    if (known) return known;
    const path = compiled
      ? deps
          .helper(
            { target: compiled, namespace, script, upload },
            name,
            AbortSignal.timeout(300_000),
          )
          .catch(() => undefined)
      : Promise.resolve(undefined);
    helpers.set(name, path);
    return path;
  }
  /** Without the helper `sh` does its work. */
  const supervisor = () => helper('kodaHook');
  const bridge = () => helper('kodaNetbridge');

  const jobOf = (line: string): HostJob | undefined => {
    const [word, id, state, ...identity] = line.split(' ');
    if (word !== 'job' || !ProcessIdSchema.safeParse(id).success || id === undefined) return;
    if (state !== 'exited' && state !== 'alive' && state !== 'lost') return;
    return { id, state, identity: identityOf(identity.join(' ')) ?? null };
  };
  const found = lines.flatMap((line) => jobOf(line) ?? []);

  /** A folder or a program that is not there is the caller's mistake, as on this computer. */
  const refused = (error: unknown): unknown =>
    error instanceof Refused
      ? new KodaError('tool.unavailable', { detail: `host command: ${error.reason}` })
      : error;
  const start = (use: Parameters<typeof begin>[2]) =>
    begin(link, clock, use).catch((error: unknown) => {
      throw refused(error);
    });
  const withSignal = (signal: AbortSignal | undefined) => (signal ? { signal } : {});

  const programs = createHostPrograms({ link, ask, run, idOf: (id) => ProcessIdSchema.parse(id) });

  return {
    hostId: link.hostId,
    namespace,
    target,
    os,
    ...{ home: home.data, path: place.path },
    trash: `${own}/trash`,
    scratch: run,
    files,
    boxes: createHostBoxes({ link, files, script, newMark, os, run, bridge }),
    programs,
    hook: supervisor,
    found,
    traits: async () => ({ posix: { supervisor: (await supervisor()) ? 'hook' : 'sh' } }),
    script,
    upload,
    async run(command, { input, ...use }) {
      const mark = newMark();
      const text = jobs.runPlain(command, place, mark, input?.length);
      const { channel } = await start({ ...use, script: text, mark, on: 'stderr' });
      // The shell has read all of the script by now, so none of this is taken for a part of it.
      if (input?.length) channel.stdin.write(input);
      return channel;
    },
    async start(id, command, { input, signal }) {
      ProcessIdSchema.parse(id);
      if (input) await files.create(`${run}/${id}.in`, input, 0o600);
      const mark = newMark();
      const text = jobs.startJob(command, place, id, mark);
      const agent = command.agent ? { forwardAgent: true } : {};
      const use = { class: 'short', ...agent, ...withSignal(signal) } as const;
      return listening(await start({ ...use, script: text, mark, on: 'stderr' }));
    },
    async follow(id, from) {
      const mark = newMark();
      const text = jobs.followJob(place, ProcessIdSchema.parse(id), from, mark);
      try {
        return listening(
          await begin(link, clock, { class: 'control', script: text, mark, on: 'stderr' }),
        );
      } catch (error) {
        if (error instanceof Refused) return undefined;
        throw error;
      }
    },
    async inspect(list) {
      if (list.length === 0) return [];
      const checked = z.array(ProcessIdSchema).parse(list);
      const answer = await ask((mark) => jobs.inspectJobs(place, checked, mark), {
        class: 'control',
      });
      return answer.flatMap((line) => jobOf(line) ?? []);
    },
    async stop(identity, graceMs) {
      const answer = await ask((mark) => jobs.stopGroup(identity, graceMs, mark), {
        class: 'control',
        timeoutMs: graceMs + SHORT_MS,
      });
      if (answer.includes('ended')) return true;
      if (answer.includes('fail gone')) return false;
      throw new KodaError('host.unreachable', { detail: 'a stop without an answer' });
    },
    async discard(list) {
      if (list.length === 0) return;
      const checked = z.array(ProcessIdSchema).parse(list);
      await ask(() => jobs.discardJobs(place, checked), { class: 'control' });
    },
    async pipes(id, command, signal) {
      const mark = newMark();
      const folder = `${run}/${ProcessIdSchema.parse(id)}.d`;
      const helper = await supervisor();
      // Without one of the two nothing would end the program with its link.
      if (!helper && !deps.streamSupervisor)
        throw new KodaError('tool.unavailable', { detail: 'no supervisor for the pipes' });
      const under = helper
        ? [helper, 'supervise', '--']
        : ['/bin/sh', '-c', deps.streamSupervisor ?? '', 'koda', folder];
      const { files } = command;
      for (const { name } of files ?? []) FileNameSchema.parse(name);
      const text = startPipes(command, place, {
        ...{ mark, folder, under },
        ...(files ? { files: programs.at(id) } : {}),
      });
      const use = { class: 'long', ...withSignal(signal) } as const;
      const { channel } = await start({ ...use, script: text, mark, on: 'stderr' });
      return { ...channel, supervisor: helper ? 'hook' : 'sh' };
    },
    async terminal(id, command, pty, signal) {
      const mark = newMark();
      const base = `${run}/${ProcessIdSchema.parse(id)}`;
      const stamp = `${base}.hb`;
      const helper = await supervisor();
      const under = helper
        ? [helper, 'supervise', '--stamp', stamp, '--identity', `${base}.pid`, '--']
        : ['/bin/sh', '-c', TERMINAL_SUPERVISOR, 'koda', stamp, `${base}.pid`];
      const text = startTerminal(command, place, { mark, stamp, under });
      const use = { class: 'long', pty, command: TERMINAL_COMMAND, ...withSignal(signal) } as const;
      const { channel } = await start({ ...use, script: text, mark, on: 'stdout' });
      let touched = 0;
      const identity = await readIdentity(`${base}.pid`).catch((error: unknown) => {
        channel.close();
        throw error;
      });
      return {
        ...channel,
        identity,
        close() {
          channel.close();
          // The supervisor ends the session when its file is gone. A hangup can be ignored.
          void files.remove(stamp).catch(() => undefined);
        },
        async touch() {
          // Only a change counts, whatever the two clocks say.
          touched = Math.max(touched + 1, Math.floor(clock.now() / 1_000));
          await files.touch(stamp, touched);
        },
      };
    },
  };

  async function readIdentity(file: string) {
    for (let n = 0; n < IDENTITY_TRIES; n += 1) {
      const bytes = await files.read(file, { offset: 0, length: 64 }).catch(() => undefined);
      const identity = bytes && identityOf(bytes.toString('latin1').trimEnd());
      if (identity) return identity;
      await new Promise<void>((resolve) => clock.setTimer(50, resolve));
    }
    throw new KodaError('host.unreachable', { detail: `no process in ${posix.basename(file)}` });
  }
}
