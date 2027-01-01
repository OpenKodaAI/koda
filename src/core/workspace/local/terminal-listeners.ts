import * as z from 'zod';
import { KodaError, systemPowerShell, type Clock } from '../../kernel';
import type { StreamingProcess, StreamingSpawner, OwnedListener } from '../ports';

const pid = z.int().positive();
const port = z.int().min(1).max(65535);
const records = z.array(z.strictObject({ pid, port, label: z.string().min(1).max(256) })).max(4096);
const unavailable = () => new KodaError('tool.unavailable');
const limit = 4 * 1024 * 1024;
const sampler = `
while ($null -ne ($line = [Console]::ReadLine())) {
  try {
    $own=@{}
    foreach ($root in (ConvertFrom-Json -InputObject $line)) { $own[[int]$root]=$true }
    $tree=Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,CreationDate
    $names=@{}
    $born=@{}
    foreach ($proc in $tree) {
      $names[[int]$proc.ProcessId]=$proc.Name
      $born[[int]$proc.ProcessId]=$proc.CreationDate
    }
    do {
      $before=$own.Count
      foreach ($proc in $tree) {
        $parent=[int]$proc.ParentProcessId
        if (-not $own[$parent]) { continue }
        if (-not $proc.CreationDate -or -not $born[$parent]) { continue }
        if ($proc.CreationDate -ge $born[$parent]) { $own[[int]$proc.ProcessId]=$true }
      }
    } while ($own.Count -gt $before)
    $results=@(Get-NetTCPConnection -State Listen | ForEach-Object {
      $owner=[int]$_.OwningProcess
      if ($own[$owner] -and $names[$owner]) { @{pid=$owner;port=[int]$_.LocalPort;label=$names[$owner]} }
    })
    [Console]::WriteLine((ConvertTo-Json -InputObject $results -Compress))
  } catch { [Console]::WriteLine("null") }
}`;
function descendants(ps: string, roots: readonly number[]) {
  const ids = new Set(roots);
  const children = new Map<number, number[]>();
  for (const row of ps.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s*$/.exec(row);
    if (!match) continue;
    const parent = Number(match[2]);
    const pending = children.get(parent) ?? [];
    pending.push(Number(match[1]));
    children.set(parent, pending);
  }
  for (const root of ids) for (const child of children.get(root) ?? []) ids.add(child);
  return ids;
}
function listeners(text: string, ids: Set<number>) {
  let processId = 0,
    label = '';
  const found: OwnedListener[] = [];
  for (const row of text.split('\n')) {
    if (row.startsWith('p')) {
      processId = Number(row.slice(1));
      label = '';
    }
    if (row.startsWith('c')) label = row.slice(1);
    const value = /^n.*:(\d+)$/.exec(row)?.[1];
    if (value && label && ids.has(processId))
      found.push({ pid: processId, port: Number(value), label });
  }
  return records.parse(found);
}
export function desktopListeners(
  platform: 'darwin' | 'win32',
  spawner: StreamingSpawner,
  clock: Clock,
  env: Readonly<Record<string, string>>,
  cwd: string,
) {
  let child: StreamingProcess | undefined, reader: AsyncIterator<Uint8Array> | undefined;
  let opening: Promise<StreamingProcess> | undefined;
  let closing: Promise<void> | undefined;
  let revision = 0;
  async function terminate(proc: StreamingProcess) {
    proc.kill('SIGKILL');
    await proc.exited;
  }
  function close() {
    if (closing) return closing;
    revision++;
    const live = child;
    const pending = opening;
    child = undefined;
    opening = undefined;
    reader = undefined;
    // The caller of start observes a failed spawn. Only a successful late launch needs reaping.
    const cleanup = live ? terminate(live) : pending?.then(terminate, () => {});
    if (!cleanup) return Promise.resolve();
    closing = cleanup.finally(() => {
      closing = undefined;
    });
    return closing;
  }
  async function start(command: string, args: string[], own = env) {
    const launch = spawner.spawn({
      owner: 'terminal',
      command,
      args,
      cwd,
      env: own,
      stdin: 'pipe',
      runId: null,
      stepId: null,
      sandboxed: false,
    });
    opening = launch;
    const proc = await launch;
    if (opening !== launch) throw unavailable();
    opening = undefined;
    child = proc;
    return proc;
  }
  async function collect(command: string, args: string[], emptyAllowed = false) {
    const proc = await start(command, args);
    proc.endInput();
    let text = '';
    for await (const chunk of proc.output) {
      text += Buffer.from(chunk).toString();
      if (text.length > limit) throw unavailable();
    }
    const { exitCode } = await proc.exited;
    child = undefined;
    if (exitCode !== 0 && !(emptyAllowed && exitCode === 1 && !text)) throw unavailable();
    return text;
  }
  async function mac(roots: readonly number[]) {
    const version = revision;
    const ids = descendants(await collect('/bin/ps', ['-axo', 'pid=,ppid=']), roots);
    if (version !== revision) throw unavailable();
    const text = await collect(
      '/usr/sbin/lsof',
      ['-nP', '-iTCP', '-sTCP:LISTEN', '-a', '-p', [...ids].join(','), '-Fpcn'],
      true,
    );
    return listeners(text, ids);
  }
  async function windows(roots: readonly number[]) {
    if (!child) {
      const shell = systemPowerShell(
        env['SystemRoot'] ?? 'C:\\Windows',
        ['CimCmdlets', 'NetTCPIP'],
        sampler,
      );
      const proc = await start(shell.command, shell.args, shell.env);
      reader = proc.output[Symbol.asyncIterator]();
    }
    if (!reader || !child) throw unavailable();
    child.write(Buffer.from(JSON.stringify(roots) + '\n'));
    const decoder = new TextDecoder();
    let line = '';
    while (!line.endsWith('\n')) {
      const result = await reader.next();
      if (result.done) throw unavailable();
      line += decoder.decode(result.value, { stream: true });
      if (line.length > limit) throw unavailable();
    }
    return records.parse(JSON.parse(line));
  }
  return {
    close,
    async sample(pids: readonly number[]) {
      if (!pids.length) return [];
      const roots = z.array(pid).parse(pids);
      const version = revision;
      // The first question on Windows waits for PowerShell to start.
      const limitMs = platform === 'win32' && !child ? 20_000 : 8_000;
      const cancel = clock.setTimer(limitMs, () => void close().catch(() => {}));
      try {
        const result = await (platform === 'win32' ? windows(roots) : mac(roots));
        if (version !== revision) throw unavailable();
        return result;
      } catch {
        await close().catch(() => {});
        throw unavailable();
      } finally {
        cancel();
      }
    },
  };
}
