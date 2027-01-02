import { win32, posix } from 'node:path';
import { TerminalViewSchema, type TerminalView } from '@koda/contracts/entities/terminals';
import { KodaError } from '../kernel';
import { remoteHost, requireLink } from './tmux';
import { buildChildEnv } from '../secrets';
import type { TerminalDeps, ScriptCommand, SignInCommand } from './ports';
import type { Workspace } from '../workspace';
import type { KodaInputs } from '@koda/contracts/rpc';
import type { Principal } from '@koda/contracts/principal';

type User = KodaInputs['code']['createTerminal'];
export type Intent =
  | { user: User; by?: Principal; restart?: TerminalView; signal?: AbortSignal }
  | { login: SignInCommand }
  | { script: ScriptCommand };
const invalid = () => new KodaError('rpc.invalid_input');
function target(d: TerminalDeps, user?: User, script?: ScriptCommand) {
  if (script) {
    const projects = d.projects();
    return projects.scriptTarget
      ? projects.scriptTarget(script.worktreeId)
      : projects.resolve(script.worktreeId);
  }
  if (user?.worktreeId) {
    const result = d.projects().resolve(user.worktreeId);
    if (user.repoId && result.repoId !== user.repoId) throw invalid();
    return result;
  }
  return user?.repoId ? d.projects().primary(user.repoId) : undefined;
}
function scriptArgs(script: ScriptCommand, windows: boolean) {
  if (!script.commands.length) throw invalid();
  if (windows)
    return ['-Command', script.commands.map((line) => line + '\nif (!$?) { exit 1 }').join('\n')];
  return ['-l', '-e', '-c', script.commands.join('\n')];
}
export function checkTarget(ws: Workspace, hostId?: string) {
  if (
    hostId ? ws.target.kind !== 'host' || ws.target.hostId !== hostId : ws.target.kind !== 'local'
  )
    throw new KodaError('core.no_host');
}
function lifetime(intent: Intent) {
  if ('user' in intent) return { linked: true, signal: intent.signal };
  if ('script' in intent) return { linked: false, signal: intent.script.signal };
  const { callbacks, hostId, prefill } = intent.login;
  if (callbacks && (!hostId || prefill !== undefined)) throw invalid();
  return { linked: !!callbacks, callbacks, signal: callbacks?.signal };
}
export function launchSignal(
  plan: Awaited<ReturnType<typeof launchPlan>>,
  controller: AbortController,
  request?: AbortSignal,
) {
  const signals = [controller.signal];
  if (plan.signal) signals.push(plan.signal);
  if (plan.link) signals.push(plan.link.signal);
  // The workspace keeps listening to this signal after spawn. The caller only owns startup.
  const cancel = () => controller.abort();
  if (request?.aborted) cancel();
  else request?.addEventListener('abort', cancel, { once: true });
  return {
    signal: AbortSignal.any(signals),
    detach: () => request?.removeEventListener('abort', cancel),
  };
}
/** Without a value the link of a tab that comes back starts nothing that is new. */
function starter(intent: Intent): Principal | undefined {
  if ('user' in intent) return intent.by;
  return 'login' in intent ? 'local-desktop' : 'system';
}
function workspace(d: TerminalDeps, hostId: string | undefined, intent: Intent) {
  if (hostId !== undefined && !remoteHost(hostId)) throw new KodaError('core.no_host');
  const { linked, callbacks, signal } = lifetime(intent);
  const link = linked && hostId ? requireLink(d, hostId) : undefined;
  const ws = d.workspace(hostId, starter(intent));
  checkTarget(ws, hostId);
  return { link, ws, callbacks, signal };
}
export async function launchPlan(d: TerminalDeps, intent: Intent) {
  const login = 'login' in intent ? intent.login : undefined;
  const user = 'user' in intent ? intent.user : undefined;
  const script = 'script' in intent ? intent.script : undefined;
  const tree = target(d, user, script);
  const restart = 'user' in intent ? intent.restart : undefined;
  const hostId = login?.hostId ?? tree?.hostId ?? (tree ? undefined : restart?.hostId);
  if (
    restart &&
    (restart.hostId !== hostId ||
      restart.worktreeId !== tree?.worktreeId ||
      restart.repoId !== tree?.repoId)
  )
    throw new KodaError('code.path_denied');
  // A person waits for the host. A tab that comes back has its link already.
  if (remoteHost(hostId) && 'user' in intent && intent.by && d.hosts?.ready)
    await d.hosts.ready(hostId, intent.signal);
  const { link, ws, callbacks, signal } = workspace(d, hostId, intent);
  const windows = ws.platform === 'win32';
  const path = windows ? win32 : posix;
  const dir = login?.cwd ?? user?.cwd ?? tree?.root ?? d.home;
  if (!path.isAbsolute(dir) || d.redactor.containsSecret(dir))
    throw new KodaError('code.path_denied');
  const cwd = await ws.realpath(dir);
  if ((restart && cwd !== restart.cwd) || d.redactor.containsSecret(cwd))
    throw new KodaError('code.path_denied');
  if (tree) {
    const relative = path.relative(tree.root, cwd);
    if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative))
      throw new KodaError('code.path_denied');
  }
  if (!login && (await ws.lstat(cwd))?.kind !== 'dir') throw new KodaError('code.path_denied');
  const source = hostId ? {} : { ...d.env, ...(login?.path ? { PATH: login.path } : {}) };
  const env = buildChildEnv({
    source,
    platform: ws.platform,
    consumer: login ? 'sign-in-terminal' : 'user-terminal',
    set: { ...login?.env, TERM: 'xterm-256color' },
    redactor: d.redactor,
  });
  const prefill = login?.prefill;
  if (
    prefill !== undefined &&
    (Buffer.byteLength(prefill) > 65536 ||
      /\p{Cc}/u.test(prefill) ||
      d.redactor.containsSecret(prefill))
  )
    throw invalid();
  const shell = windows
    ? hostId
      ? 'powershell.exe'
      : (d.windowsShell?.() ?? 'powershell.exe')
    : (user && link?.shell) || env['SHELL'] || '/bin/sh';
  const argv =
    __KODA_TEST_HOOKS__ && d.testEcho && user && !hostId
      ? [
          process.execPath,
          '-e',
          "require('node:readline').createInterface({input:process.stdin}).on('line',line=>process.stdout.write('koda-echo:'+line+'\\n'))",
        ]
      : login && prefill === undefined
        ? login.argv
        : [shell, ...(script ? scriptArgs(script, windows) : windows ? [] : ['-l'])];
  const program = login ? 'signin' : (argv[0] ?? '');
  const kind: TerminalView['kind'] = login ? 'signin' : (script?.kind ?? 'user');
  const view = TerminalViewSchema.parse({
    id: restart?.id ?? d.ids.next('trm'),
    ...(tree ? { repoId: tree.repoId, worktreeId: tree.worktreeId } : {}),
    ...(hostId ? { hostId } : {}),
    title: restart?.title ?? d.redactor.redact(path.basename(program)).text.slice(0, 256),
    kind,
    cwd,
    shell: d.redactor.redact(program).text,
    cols: user?.cols ?? 100,
    rows: user?.rows ?? 30,
    state: 'starting',
    exitCode: null,
  });
  const lines = d.settings.get('terminal.scrollback');
  const timeoutMs = script ? (script.kind === 'setup' ? 30 : 5) * 60000 : 0;
  return {
    link,
    ws,
    view,
    argv,
    env,
    prefill,
    callbacks,
    signal,
    restart: !!restart,
    timeoutMs,
    scrollback: typeof lines === 'number' ? lines : 10000,
  };
}
