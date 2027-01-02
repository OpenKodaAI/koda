import { delimiter, dirname, join } from 'node:path';
import { realpath, rm } from 'node:fs/promises';
import { KodaError } from '../../kernel';
import { batchArguments, type SpawnedProcess } from '../../processes';
import type { McpEndpoint, McpServerPolicy } from '../ports';
import { boundValues } from './binding';
import type { Server } from './records';
import { childEnv } from './commands';
import { openOnHost } from './remote/endpoint';
import { privateValues, endpointUrl } from './fields';
import { binaryPins, invalid } from './review';
import { engine, containerInvocation } from './packages';
import { type Deps, ownDirectory, replay, sandboxAvailable, type Preview } from './prepare';
import type { ServerLogs } from './logs';

export function launchPolicy(row: Server): McpServerPolicy {
  const { id, config: c, accountId, hash } = row;
  return {
    serverId: id,
    configHash: hash,
    name: c.name,
    scope: c.scope,
    accountId,
    hostId: c.hostId,
    callTimeoutMs: c.callTimeoutMs,
    concurrency: c.concurrency,
  };
}
type Cleanup = () => void | Promise<void>;
type Values = Omit<ReturnType<typeof privateValues>, 'settings'> & {
  settings: Readonly<Record<string, string>>;
};
async function http(
  d: Deps,
  row: Server,
  values: Values,
  signal: AbortSignal,
): Promise<McpEndpoint> {
  const url = values.url ?? invalid();
  const parsed = endpointUrl(url);
  const headers = values.headers;
  const oauth = row.config.authKind === 'oauth' && (!row.accountId || row.enabled);
  if (parsed.username || parsed.password) {
    if (oauth || headers.has('Authorization')) invalid();
    const basic = decodeURIComponent(parsed.username) + ':' + decodeURIComponent(parsed.password);
    headers.set('Authorization', 'Basic ' + Buffer.from(basic).toString('base64'));
    parsed.username = parsed.password = '';
  }
  if (oauth) {
    const owner = row.accountId ? { accountId: row.accountId } : { serverId: row.id };
    const auth = await d.authorization.headers({ resource: parsed.href, owner }, signal);
    auth.forEach((value, name) => headers.set(name, value));
  }
  return { transport: 'http', url: parsed.href, headers, oauth };
}
async function binaryCommand(
  d: Deps,
  row: Server,
  l: { command: string },
  cwd: string,
  args: string[],
  readRoots: string[],
) {
  const c = row.config;
  const pins = await binaryPins(
    l.command,
    c.args.map((a) => (typeof a === 'string' ? a : { secret: true })),
    cwd,
  ).catch(() => {
    throw new KodaError('mcp.consent_required');
  });
  if (
    pins.integrity !== row.pins.integrity ||
    JSON.stringify(pins.files) !== JSON.stringify(row.pins.files)
  )
    throw new KodaError('mcp.consent_required');
  let command = l.command;
  readRoots.push(command, ...pins.files.map((f) => f.path));
  if (process.platform === 'win32' && /\.(bat|cmd)$/i.test(command)) {
    args = batchArguments(command, args) ?? invalid();
    command = join(d.env.SystemRoot ?? invalid(), 'System32', 'cmd.exe');
  }
  return { command, args };
}
async function confinement(
  d: Deps,
  row: Server,
  cleanup: Cleanup[],
  readRoots: string[],
  data: string,
  temp: string,
) {
  if (!row.config.sandbox) return {};
  const listener = await d.openEgress(row.id, row.config.sandboxHosts);
  cleanup.push(() => listener.close());
  return {
    profile: {
      readRoots,
      writeRoots: [data, temp],
      runTempDir: temp,
      proxyPort: listener.port,
      proxyUrl: listener.proxyUrl,
    },
  };
}
async function managedPython(root: string, path: string) {
  // The venv runs a symlink. Grant just the installation containing its target.
  const executable = await realpath(join(path, '.venv', 'bin', 'python')).catch(() => undefined);
  if (!executable) return;
  const bin = dirname(executable);
  const installation = dirname(bin);
  if (
    bin === join(installation, 'bin') &&
    dirname(installation) === join(root, 'runtime', 'python')
  )
    return installation;
}

async function local(
  d: Deps,
  row: Server,
  v: Values,
  controller: AbortController,
  cleanup: Cleanup[],
  preview?: Preview,
) {
  const { signal } = controller;
  const { config: c, id } = row;
  const l = c.launch ?? invalid();
  sandboxAvailable(d, c.sandbox);
  const data = await ownDirectory(join(d.root, 'data', id));
  const temp = join(d.root, 'tmp', id);
  await ownDirectory(dirname(temp));
  await rm(temp, { recursive: true, force: true });
  await ownDirectory(temp);
  const cwd = c.cwd ?? data;
  const own = { ...v.settings, ...v.env };
  const env = childEnv(d, temp, own);
  const readRoots = [data, temp];
  let args = v.args;
  let command: string;
  let installation: Preview | undefined;
  if (l.kind === 'binary') {
    ({ command, args } = await binaryCommand(d, row, l, cwd, args, readRoots));
  } else if (l.kind === 'oci') {
    command = await engine(d);
    args = containerInvocation(l, Object.keys(own), c.sandboxHosts, args, data);
  } else {
    const pkg = await replay(d, row, l, signal, preview);
    installation = pkg;
    if (preview && pkg !== preview)
      cleanup.push(() => rm(pkg.path, { recursive: true, force: true }));
    const kind = l.kind === 'npm' ? 'node' : 'uv';
    const runtime = await d.runtime.acquire(kind, controller);
    cleanup.push(runtime.release);
    env.PATH = [dirname(runtime.command), env.PATH].filter(Boolean).join(delimiter);
    readRoots.push(pkg.path, dirname(runtime.command));
    if (c.sandbox && l.kind === 'pypi') {
      const installation = await managedPython(d.root, pkg.path);
      if (installation) readRoots.push(installation);
    }
    command = l.kind === 'npm' ? runtime.command : pkg.bin;
    if (l.kind === 'npm') args = [pkg.bin, ...args];
  }
  const sandbox = await confinement(d, row, cleanup, readRoots, data, temp);
  if (signal.aborted) throw new KodaError('rpc.cancelled');
  const child = d.mcpSpawner.spawn({
    owner: 'mcp',
    runId: null,
    stepId: null,
    command,
    args,
    cwd,
    env,
    mcpEnvKeys: Object.keys(own),
    sandboxed: c.sandbox,
    ...sandbox,
  });
  const spawned = await child.catch((error: unknown) => {
    if (error instanceof KodaError && error.code === 'tool.unavailable')
      throw new KodaError('mcp.spawn_failed');
    throw error;
  });
  return { child: spawned, firstStart: !!installation && d.installations.firstStart(installation) };
}
async function shutdown(d: Deps, child: SpawnedProcess) {
  child.stdin?.on('error', () => {});
  child.stdin?.end();
  let cancel = () => {};
  try {
    const finished = await Promise.race([
      child.exited.then(() => true),
      new Promise<false>((resolve) => {
        cancel = d.clock.setTimer(3000, () => resolve(false));
      }),
    ]);
    if (!finished) {
      await child.stop(2000);
      await child.exited;
    }
  } finally {
    cancel();
  }
}
export async function openEndpoint(
  d: Deps,
  row: Server,
  logs: ServerLogs,
  controller: AbortController,
  preview?: Preview,
) {
  const { signal } = controller;
  const cleanup: Cleanup[] = [() => d.redactor.release('child:' + row.id)];
  let child: SpawnedProcess | undefined;
  async function close() {
    try {
      if (child) await shutdown(d, child);
    } finally {
      for (const fn of cleanup.reverse()) await fn();
    }
  }
  try {
    const values = row.accountId
      ? await boundValues(d, row, row.accountId, signal)
      : privateValues(d, row);
    let endpoint: McpEndpoint;
    let firstStart = false;
    let gone: Promise<boolean> | undefined;
    if (row.config.transport === 'http') endpoint = await http(d, row, values, signal);
    else {
      if (row.config.hostId) {
        const env = { ...values.settings, ...values.env };
        const there = await openOnHost(d, row, { ...values, env }, signal, cleanup, preview);
        ({ child, firstStart } = there);
        gone = there.lost;
      } else ({ child, firstStart } = await local(d, row, values, controller, cleanup, preview));
      logs.stderr(child.stderr, [
        ...Object.values(values.env),
        ...values.args.filter((_, i) => typeof row.config.args[i] !== 'string'),
      ]);
      endpoint = { transport: 'stdio', child };
    }
    return { endpoint, close, firstStart, gone };
  } catch (e) {
    await close();
    throw e;
  }
}
