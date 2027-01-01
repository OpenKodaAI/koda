import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { KodaError, type Clock } from '../../kernel';
import { answerOf, streamsOf, xml, type DeskStreams, type StartChild } from './child';

const LAUNCHCTL = '/bin/launchctl';
const ANSWER_MS = 20_000;
/** `launchd` still ends the one before for a moment, and refuses a new one of the same name. */
const TRIES = 6;
const AGAIN_MS = 500;

/** It lives in the session at the screen and is started by hand, so nothing starts at a login. */
export const agentOf = (
  label: string,
  line: readonly string[],
) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${xml(label)}</string>
  <key>ProgramArguments</key>
  <array>
${line.map((one) => `    <string>${xml(one)}</string>`).join('\n')}
  </array>
  <key>LimitLoadToSessionType</key>
  <string>Aqua</string>
  <key>ProcessType</key>
  <string>Interactive</string>
  <key>RunAtLoad</key>
  <true/>
</dict>
</plist>
`;

/** The user who is logged in at the screen of this Mac owns its console. */
export const atConsole = (uid: number, file = '/dev/console'): Promise<boolean> =>
  stat(file).then(
    (found) => found.uid === uid,
    () => false,
  );

/**
 * Starts `Koda Desk.app` at the screen of the user of a Mac (L23 §5.11). `launchd` starts it, so
 * macOS counts the permissions of the person for this app and for nothing else that this Core
 * starts. Each start has a token of its own, and the app closes a connection without it.
 */
export function createMacDesk(deps: {
  clock: Pick<Clock, 'setTimer'>;
  uid: number;
  /** `~/.koda/desk` */
  folder: string;
  /** `run` of this namespace. Only this user can open it. */
  run: string;
  namespace: string;
  random(bytes: number): Buffer;
  /** The SHA-256 of the app in this folder (L29 §5.2). */
  hashOf(app: string): Promise<string | undefined>;
  present(): Promise<boolean>;
  spawn: StartChild;
}): () => Promise<DeskStreams> {
  const { clock, run } = deps;
  const app = join(deps.folder, 'Koda Desk.app');
  const program = join(app, 'Contents', 'MacOS', 'koda-desk');
  const label = `dev.koda.desk.${deps.namespace}`;
  const domain = `gui/${deps.uid.toString()}`;
  const [socket, token] = [join(run, 'desk.sock'), join(run, 'desk.token')];
  const agent = join(run, 'desk.plist');

  async function launchctl(...args: string[]): Promise<boolean> {
    const over = new AbortController();
    const cancel = clock.setTimer(ANSWER_MS, () => over.abort());
    try {
      return (await answerOf(deps.spawn, LAUNCHCTL, args, over.signal))?.code === 0;
    } finally {
      cancel();
    }
  }
  const rest = () => new Promise<void>((done) => void clock.setTimer(AGAIN_MS, done));

  /** Somebody can have changed the app since the desktop placed it. */
  async function whole(): Promise<boolean> {
    const known = await readFile(join(deps.folder, 'app.sha256'), 'utf8').catch(() => '');
    return /^[0-9a-f]{64}\n$/.test(known) && (await deps.hashOf(app)) === known.trim();
  }
  async function put(file: string, text: string): Promise<void> {
    await rm(file, { force: true });
    await writeFile(file, text, { flag: 'wx', mode: 0o600 });
  }

  return async () => {
    if (!(await whole())) throw new KodaError('computer.unsupported');
    if (!(await deps.present())) throw new KodaError('computer.unattended_denied');
    // A new start each time: macOS tells a program that runs nothing of a permission that is new.
    await launchctl('bootout', `${domain}/${label}`);
    await mkdir(run, { recursive: true, mode: 0o700 });
    await rm(socket, { force: true });
    await put(token, deps.random(32).toString('hex'));
    await put(agent, agentOf(label, [program, 'listen', socket, token]));
    for (let left = TRIES; !(await launchctl('bootstrap', domain, agent)); left--) {
      if (left === 1) throw new KodaError('computer.driver_failed');
      await rest();
    }
    return streamsOf(await deps.spawn(program, ['connect', socket, token]));
  };
}
