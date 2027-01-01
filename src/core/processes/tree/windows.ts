import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import * as z from 'zod';
import { KodaError, systemPowerShell, type Clock } from '../../kernel';
import type { ProcessProbe } from '../tree-ports';
import { selectTree, type TableRow } from './select';

/**
 * The process table from one PowerShell that stays open while someone watches (L22 §5.3, R4412).
 * Starting it takes longer than a pass may, so `open` waits for it and `tree` only asks. In
 * PowerShell a comma binds more tightly than a plus, so a sum inside a list needs its own line.
 */

const SAMPLER = `
function Read-Table {
  $rows=@(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,WorkingSetSize,KernelModeTime,UserModeTime,Name,CreationDate | ForEach-Object {
    $born=if ($_.CreationDate) { $_.CreationDate.ToFileTimeUtc() } else { 0 }
    $busy=[long]$_.KernelModeTime+[long]$_.UserModeTime
    ,@([long]$_.ProcessId,[long]$_.ParentProcessId,[long]$_.WorkingSetSize,$busy,$born,[string]$_.Name)
  })
  ConvertTo-Json -InputObject $rows -Compress
}
$null=Read-Table
[Console]::WriteLine('ready')
while ($null -ne [Console]::ReadLine()) {
  try { [Console]::WriteLine((Read-Table)) } catch { [Console]::WriteLine('null') }
}`;
/** The first look at the table connects to the service behind it, which a pass has no time for. */
const START_MS = 30_000;
const PASS_MS = 5_000;
/** 100 ns, the unit of the processor times and of the start. */
const TICKS_PER_MS = 10_000;
const MAX_LINE = 4 * 1_024 * 1_024;
const MAX_REASON = 300;

const count = z.number().min(0);
const RowsSchema = z.array(z.tuple([count, count, count, count, count, z.string()])).max(20_000);

export function parseRows(line: string): TableRow[] {
  return RowsSchema.parse(JSON.parse(line)).map(([pid, parentPid, bytes, ticks, born, name]) => ({
    pid,
    parentPid,
    bytes,
    cpuMs: ticks / TICKS_PER_MS,
    startedAt: born || null,
    name,
  }));
}

interface Sampler {
  ask(ms: number, signal: AbortSignal, request?: string): Promise<string>;
  end(): void;
}

export type StartSampler = () => ChildProcessWithoutNullStreams;

function startPowerShell(systemRoot: string): ChildProcessWithoutNullStreams {
  const { command, args, env } = systemPowerShell(systemRoot, ['CimCmdlets'], SAMPLER);
  return spawn(command, args, { env, windowsHide: true, stdio: 'pipe' });
}

function connect(child: ChildProcessWithoutNullStreams, clock: Clock, ended: () => void): Sampler {
  let text = '';
  let said = '';
  let waiting: { resolve(line: string): void; reject(error: unknown): void } | undefined;
  const failed = () =>
    new KodaError('core.internal', { detail: `the process table is not read. ${said}`.trim() });
  function end() {
    child.kill();
    waiting?.reject(failed());
    waiting = undefined;
    ended();
  }
  child.on('error', end);
  child.on('exit', end);
  child.stdin.on('error', end);
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
    said = (said + chunk).slice(0, MAX_REASON);
  });
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    text += chunk;
    const lineEnd = text.indexOf('\n');
    if (lineEnd < 0) {
      if (text.length > MAX_LINE) end();
      return;
    }
    const line = text.slice(0, lineEnd).trim();
    text = text.slice(lineEnd + 1);
    waiting?.resolve(line);
    waiting = undefined;
  });
  return {
    end,
    async ask(ms, signal, request) {
      signal.throwIfAborted();
      const answer = new Promise<string>((resolve, reject) => {
        waiting = { resolve, reject };
      });
      // An answer that comes late would be read as the answer to the next question.
      const cancel = clock.setTimer(ms, end);
      signal.addEventListener('abort', end, { once: true });
      try {
        if (request !== undefined) child.stdin.write(request);
        return await answer;
      } finally {
        cancel();
        signal.removeEventListener('abort', end);
      }
    },
  };
}

export function windowsProbe(deps: {
  clock: Clock;
  systemRoot: string;
  start?: StartSampler;
}): ProcessProbe {
  let current: Sampler | undefined;
  return {
    async open(signal) {
      if (current) return;
      const child = (deps.start ?? (() => startPowerShell(deps.systemRoot)))();
      const sampler = connect(child, deps.clock, () => {
        if (current === sampler) current = undefined;
      });
      current = sampler;
      await sampler.ask(START_MS, signal);
    },
    async tree(roots, signal) {
      if (!current) throw new KodaError('core.internal', { detail: 'no process sampler' });
      return selectTree(parseRows(await current.ask(PASS_MS, signal, '\n')), roots);
    },
    close() {
      current?.end();
    },
  };
}
