import type { TerminalDeps } from './ports';
import type { ProcessHandle, PtyControl } from '../workspace';
import type { CancelTimer } from '../kernel';
import { terminalOutput } from './output';
import type { terminalRows } from './rows';
import type { HostLink, tmuxSession } from './tmux';
import type { TerminalView } from '@koda/contracts/entities/terminals';

export function runPty(
  d: TerminalDeps,
  rows: ReturnType<typeof terminalRows>,
  view: TerminalView,
  proc: ProcessHandle,
  pty: PtyControl,
  onText: ((s: string) => void) | undefined,
  link?: HostLink,
  tmux?: ReturnType<typeof tmuxSession>,
) {
  const { id } = view;
  // An exited PTY must stop accepting input even while its last screen is still draining.
  const input = new AbortController();
  const endInput = () => input.abort();
  void proc.exited.then(endInput, endInput);
  const output = terminalOutput(d.clock, pty, d.redactor);
  let checkpoint: CancelTimer | undefined,
    writing = Promise.resolve();
  let stopped = false,
    disconnected = false;
  let removal: Promise<boolean> | undefined;
  function save() {
    checkpoint = undefined;
    if (view.kind === 'signin') return;
    writing = writing
      .then(async () => {
        const screen = await output.snapshot(
          Math.max(0, 2000 - (rows.current(id)?.rows ?? view.rows)),
        );
        if (screen.data) await rows.save(id, screen.data);
      })
      .catch(() => {
        /* A failed capture or write preserves the previous checkpoint and cannot block exit. */
      });
  }
  function disconnect() {
    if (disconnected) return;
    disconnected = true;
    stop();
    if (tmux) rows.connectionState(id, 'lost');
  }
  link?.signal.addEventListener('abort', disconnect, { once: true });
  function stop(killing?: Promise<boolean>) {
    if (killing) removal = killing;
    if (stopped) return;
    stopped = true;
    endInput();
    output.unblock();
    proc.kill('SIGKILL');
  }
  async function drain() {
    try {
      for await (const chunk of proc.output) {
        const data = Buffer.from(chunk).toString();
        output.push(data);
        onText?.(data);
        if (view.kind !== 'signin' && !checkpoint) checkpoint = d.clock.setTimer(3000, save);
      }
      const status = await proc.exited;
      return stopped ? null : status.exitCode;
    } catch {
      stop();
      return null;
    }
  }
  async function sessionSurvived() {
    if (!tmux) return false;
    // A client may exit before the disconnect notification. Only a confirmed absence is final.
    const exists = disconnected || !!removal || (await tmux.exists().catch(() => true));
    if (removal) return !(await removal);
    return disconnected || exists;
  }
  function publishEnd(code: number | null, survived: boolean) {
    const lost = survived || (disconnected && !!tmux && !removal);
    link?.signal.removeEventListener('abort', disconnect);
    // The attach process does not report the exit status of the shell inside tmux.
    const status = tmux || disconnected ? null : code;
    output.finish(lost ? 'lost' : status);
    if (lost) rows.connectionState(id, 'lost');
    else rows.transition(id, 'exited', status);
    return status;
  }
  async function finish() {
    const code = await drain();
    checkpoint?.();
    save();
    await writing;
    pty.dispose?.();
    return publishEnd(code, await sessionSurvived());
  }
  return { proc, pty, stop, link, disconnect, output, input: input.signal, exited: finish() };
}
