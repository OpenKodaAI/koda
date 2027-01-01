import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join, win32 } from 'node:path';
import { PassThrough } from 'node:stream';
import * as z from 'zod';
import { KodaError, type Clock } from '../../kernel';
import { answerOf, streamsOf, xml, type DeskStreams, type StartChild } from './child';
import { findDesk } from './desk';

/** One question to a program of Windows. */
const ANSWER_MS = 20_000;
/** The other end of the pipe waits for so long, so nothing starts after it. */
const JOIN_MS = 25_000;

const Session = z.strictObject({
  session: z.enum(['active', 'locked', 'none']),
  user: z.string().regex(/^S-1-[\d-]{3,180}$/),
});

/**
 * A task that runs once, in the session of this user and with the rights that any program of theirs
 * has. `InteractiveToken` runs only while the person is logged in and needs no password.
 */
export const taskOf = (
  user: string,
  program: string,
  pipe: string,
) => `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <Principals>
    <Principal id="user">
      <UserId>${xml(user)}</UserId>
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Hidden>true</Hidden>
    <Priority>5</Priority>
  </Settings>
  <Actions Context="user">
    <Exec>
      <Command>${xml(program)}</Command>
      <Arguments>join ${xml(pipe)}</Arguments>
    </Exec>
  </Actions>
</Task>
`;

/**
 * Starts `koda-desk` at the screen of the user of a Windows host (L23 §5.11, L24b §5.30). This Core
 * lives in session 0, which has no desktop. So one `koda-desk` is its child and makes a pipe with a
 * name that nobody can guess, and Windows starts the other one in the session of the person.
 */
export function createWindowsDesk(deps: {
  clock: Pick<Clock, 'setTimer'>;
  /** `%USERPROFILE%\.koda\bin` */
  bin: string;
  /** `run` of this namespace. Only this user can open it. */
  run: string;
  namespace: string;
  /** `C:\Windows` */
  systemRoot: string;
  random(bytes: number): Buffer;
  spawn: StartChild;
}): () => Promise<DeskStreams> {
  const { clock, run } = deps;
  const schtasks = win32.join(deps.systemRoot, 'System32', 'schtasks.exe');
  const task = `koda-desk-${deps.namespace}`;

  async function ask(command: string, args: readonly string[]) {
    const over = new AbortController();
    const cancel = clock.setTimer(ANSWER_MS, () => over.abort());
    try {
      return await answerOf(deps.spawn, command, args, over.signal);
    } finally {
      cancel();
    }
  }
  const forget = () => void ask(schtasks, ['/Delete', '/TN', task, '/F']);

  async function start(user: string, program: string, pipe: string): Promise<boolean> {
    const file = join(run, `desk-${pipe}.xml`);
    await mkdir(run, { recursive: true });
    try {
      // Windows reads no other form than this one with the mark of its order.
      const text = '\ufeff' + taskOf(user, program, pipe);
      await writeFile(file, text, { encoding: 'utf16le', flag: 'wx', mode: 0o600 });
      const made = await ask(schtasks, ['/Create', '/TN', task, '/XML', file, '/F']);
      return made?.code === 0 && (await ask(schtasks, ['/Run', '/TN', task]))?.code === 0;
    } finally {
      await rm(file, { force: true });
    }
  }

  return async () => {
    const program = await findDesk(deps.bin, null, 'koda-desk.exe');
    if (program === undefined) throw new KodaError('computer.unsupported');
    const said = await ask(program, ['session']);
    const session = Session.safeParse(said?.code === 0 ? readJson(said.words) : undefined);
    if (!session.success) throw new KodaError('computer.driver_failed');
    if (session.data.session !== 'active') throw new KodaError('computer.unattended_denied');

    const pipe = deps.random(16).toString('hex');
    const bridge = await streamsOf(await deps.spawn(program, ['bridge', pipe]));
    if (!(await start(session.data.user, program, pipe).catch(() => false))) {
      forget();
      bridge.close();
      throw new KodaError('computer.driver_failed');
    }
    // The task goes when the program has started: its first word says so. The program stays.
    const stdout = new PassThrough();
    let waiting = true;
    const over = () => {
      if (waiting) forget();
      waiting = false;
      cancel();
    };
    const cancel = clock.setTimer(JOIN_MS, over);
    bridge.stdout.once('data', over);
    for (const end of ['close', 'error'])
      bridge.stdout.on(end, () => {
        over();
        stdout.end();
      });
    bridge.stdout.pipe(stdout);
    return { ...bridge, stdout };
  };
}

function readJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
