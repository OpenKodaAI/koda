import { win32, posix } from 'node:path';
import { KodaError } from '../../kernel';
import type { ExternalStart } from '../ports';
import type { AdapterLaunch, AdapterDeps } from './ports';
type Scratch = Awaited<ReturnType<AdapterDeps['scratch']>>;

export function helper(start: ExternalStart, launch: AdapterLaunch) {
  if (!start.bridge) return null;
  if (launch.helper)
    return {
      command: launch.helper.command,
      args: [...(launch.helper.prefix ?? []), 'mcp', ...launch.helper.args],
    };
  if (start.drive === 'ssh-channel' || start.bridge.tokenFile !== null)
    throw new KodaError('runtime.helper_unavailable');
  return null;
}

export function codexPolicy(start: ExternalStart, shot: boolean) {
  const mode = start.permissionMode;
  return {
    approvalPolicy:
      shot || mode === 'ask' ? 'untrusted' : mode === 'full-access' ? 'never' : 'on-request',
    sandbox: shot || mode === 'plan' ? 'read-only' : 'workspace-write',
  };
}

function claudeMode(start: ExternalStart, launch: AdapterLaunch) {
  switch (start.permissionMode) {
    case 'ask':
      return 'default';
    case 'plan':
      return 'plan';
    case 'auto-edit':
      return 'acceptEdits';
    case 'full-access':
      return launch.mediation === 'none' ? 'bypassPermissions' : 'acceptEdits';
  }
}

function settings(start: ExternalStart, launch: AdapterLaunch) {
  if (launch.mediation === 'none') return {};
  if (!start.bridge) throw new KodaError('runtime.hook_unreachable');
  const common = { timeout: 86500, onFailure: 'block' };
  if (launch.mediation === 'helper' && !launch.helper)
    throw new KodaError('runtime.helper_unavailable');
  if (launch.helper) {
    const { command, prefix = [], args } = launch.helper;
    // The CLI still substitutes path placeholders inside exec arguments.
    if (
      [command, ...prefix, ...args].some(
        (part) => !/^[\p{L}\p{M}\p{N}_./:@\\ ()'&+#,~[\]-]+$/u.test(part),
      )
    )
      throw new KodaError('runtime.blocked_by_policy');
  }
  const hook = launch.helper
    ? {
        type: 'command',
        command: launch.helper.command,
        args: [...(launch.helper.prefix ?? []), 'pre-tool-use', ...launch.helper.args],
        ...common,
      }
    : {
        type: 'http',
        url: new URL('/pre-tool-use', start.bridge.url).href,
        headers: { Authorization: 'Bearer $KODA_BRIDGE_TOKEN' },
        allowedEnvVars: ['KODA_BRIDGE_TOKEN'],
        ...common,
      };
  return { hooks: { PreToolUse: [{ matcher: '*', hooks: [hook] }] } };
}

async function claude(
  start: ExternalStart,
  launch: AdapterLaunch,
  temp: Scratch,
  id: string,
  shot: boolean,
) {
  const path = start.workspace.platform === 'win32' ? win32 : posix;
  async function file(name: string, body: string) {
    const dest = path.join(temp.dir, name);
    if (temp.write) await temp.write(name, Buffer.from(body));
    else await start.workspace.write(dest, Buffer.from(body), 0o600);
    return dest;
  }
  const local = shot ? null : helper(start, launch);
  const servers =
    !shot && start.bridge
      ? {
          koda: local ?? {
            type: 'http',
            url: start.bridge.url,
            headers: { Authorization: 'Bearer ${KODA_BRIDGE_TOKEN}' },
          },
        }
      : {};
  const config = await file('mcp.json', JSON.stringify({ mcpServers: servers }));
  const prompt = await file('instructions.txt', start.instructions);
  const args = [
    ...launch.argv,
    '-p',
    '--model',
    start.model.slug,
    '--strict-mcp-config',
    '--mcp-config',
    config,
    '--append-system-prompt-file',
    prompt,
  ];
  if (shot)
    return [
      ...args,
      '--output-format',
      'json',
      '--max-turns',
      '1',
      '--tools',
      '',
      '--no-session-persistence',
    ];
  const flags = await file('settings.json', JSON.stringify(settings(start, launch)));
  return [
    ...args,
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    '--verbose',
    '--include-partial-messages',
    ...(launch.effort && start.model.effort ? ['--effort', start.model.effort] : []),
    '--permission-mode',
    claudeMode(start, launch),
    ...(launch.mediation !== 'none' ? ['--permission-prompt-tool', 'mcp__koda__approve'] : []),
    '--settings',
    flags,
    start.resumeExternalId ? '--resume' : '--session-id',
    id,
  ];
}

export async function command(
  start: ExternalStart,
  launch: AdapterLaunch,
  temp: Scratch | null,
  id: string,
  shot: boolean,
) {
  switch (start.installation) {
    case 'claude-cli':
      if (!temp) throw new KodaError('runtime.blocked_by_policy');
      return claude(start, launch, temp, id, shot);
    case 'codex':
      return [...launch.argv, 'app-server', '-c', 'mcp_servers={}'];
    case 'copilot':
      return [...launch.argv, '--headless', '--no-auto-update'];
    default:
      return [...launch.argv];
  }
}

export function thread(start: ExternalStart, launch: AdapterLaunch, shot: boolean) {
  const servers =
    shot || !start.bridge
      ? {}
      : {
          koda: helper(start, launch) ?? {
            url: start.bridge.url,
            bearer_token_env_var: 'KODA_BRIDGE_TOKEN',
          },
        };
  return {
    model: start.model.slug,
    cwd: start.cwd,
    ...codexPolicy(start, shot),
    baseInstructions: start.instructions,
    config: { mcp_servers: servers },
    ...(start.resumeExternalId ? { threadId: start.resumeExternalId } : { ephemeral: shot }),
  };
}
