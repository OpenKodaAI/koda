import type { HostMetrics } from '@koda/contracts/entities/host-capabilities';
import { POSIX_COMMAND, WINDOWS_COMMAND, windowsLine } from '../script';
import { MEMORY, NATIVE_CALL } from '../windows/shell';

/**
 * How busy a host is (L24b §5.9). The host only prints what it has. The numbers are made here, and
 * what it does not say is null.
 */

const MARK = 'koda-is';

/** `top` of macOS has a wrong first sample, so the second one counts. */
const POSIX_SCRIPT = `LC_ALL=C; export LC_ALL
PATH="\${PATH:-/usr/bin:/bin}:/usr/sbin:/sbin"; export PATH
koda_say() { while IFS= read -r koda_line; do printf '%s %s %s\\n' ${MARK} "$1" "$koda_line"; done; }
if [ -r /proc/stat ]; then
  head -n 1 /proc/stat | koda_say cpu
  koda_say load < /proc/loadavg
  grep -E '^Mem(Total|Available):' /proc/meminfo | koda_say memory
else
  top -l 2 -n 0 -s 1 < /dev/null 2> /dev/null | grep '^CPU usage' | tail -n 1 | koda_say top
  sysctl -n vm.loadavg 2> /dev/null | koda_say load
  sysctl -n hw.memsize 2> /dev/null | koda_say memsize
  vm_stat 2> /dev/null | koda_say pages
fi
df -Pk "$HOME" 2> /dev/null | tail -n 1 | koda_say disk
exit 0
`;

/**
 * In the words of the other one. WMI answers no user of an SSH session who is not an administrator
 * (R5578), so the functions of Windows are asked. The time of the kernel has the idle time in it.
 * Windows has no load average.
 */
const WINDOWS_SCRIPT = `$ErrorActionPreference='SilentlyContinue'
function Say($name,$value){ if("$value" -ne ''){ [Console]::Out.WriteLine('${MARK} ' + $name + ' ' + $value) } }
${NATIVE_CALL}$times=Native-Call 'kernel32.dll' 'GetSystemTimes' ([bool]) ([type[]]@([byte[]],[byte[]],[byte[]]))
$idle=New-Object byte[] 8; $kernel=New-Object byte[] 8; $user=New-Object byte[] 8
if($times::GetSystemTimes($idle,$kernel,$user)){
  $rests=[BitConverter]::ToInt64($idle,0)
  Say 'cpu' "$([BitConverter]::ToInt64($user,0)) 0 $([BitConverter]::ToInt64($kernel,0)-$rests) $rests"
}
${MEMORY}if($room){ Say 'memory' ('MemTotal: ' + [Math]::Floor($room[0]/1024) + ' kB'); Say 'memory' ('MemAvailable: ' + [Math]::Floor($room[1]/1024) + ' kB') }
$drive=New-Object IO.DriveInfo $env:USERPROFILE.Substring(0,1)
if($drive.IsReady){ Say 'drive' ('' + $drive.AvailableFreeSpace + ' ' + $drive.TotalSize) }
exit 0
`;

export const metricsRequest = (platform: 'posix' | 'windows') =>
  platform === 'windows'
    ? { command: WINDOWS_COMMAND, input: windowsLine(WINDOWS_SCRIPT) }
    : { command: POSIX_COMMAND, input: POSIX_SCRIPT };

/** What the processors did since the host started. Only the difference of two says something. */
export interface CpuTimes {
  busy: number;
  total: number;
}

const percent = (value: number) => Math.round(Math.min(100, Math.max(0, value)) * 10) / 10;

function cpuTimes(line: string | undefined): CpuTimes | undefined {
  // user, nice, system, idle, iowait, irq, softirq, steal. The time of guests is in `user` too.
  const times = (line?.match(/\d+/g) ?? []).slice(0, 8).map(Number);
  const [idle, waiting = 0] = times.slice(3, 5);
  if (idle === undefined) return undefined;
  const total = times.reduce((sum, time) => sum + time, 0);
  return { busy: total - idle - waiting, total };
}

function numberIn(lines: readonly string[] | undefined, pattern: RegExp): number | null {
  for (const line of lines ?? []) {
    const found = pattern.exec(line)?.[1];
    if (found !== undefined && Number.isFinite(Number(found))) return Number(found);
  }
  return null;
}
const times = (value: number | null, by: number) => (value === null ? null : value * by);
const less = (from: number | null, value: number | null) =>
  from === null || value === null ? null : Math.max(0, from - value);

/** What the activity monitor of macOS calls used: programs, the system and what is compressed. */
function macMemory(pages: readonly string[] | undefined): number | null {
  const of = (name: string) => numberIn(pages, new RegExp(`^${name}:\\s+(\\d+)`));
  const size = numberIn(pages, /page size of (\d+) bytes/);
  const parts = [
    less(of('Anonymous pages'), of('Pages purgeable')),
    of('Pages wired down'),
    of('Pages occupied by compressor'),
  ];
  let sum = 0;
  for (const part of parts) {
    if (part === null) return null;
    sum += part;
  }
  return times(size, sum);
}

export function readMetrics(
  output: string,
  before: CpuTimes | undefined,
  at: string,
): { metrics: HostMetrics; cpu: CpuTimes | undefined } {
  const said = new Map<string, string[]>();
  for (const line of output.split('\n')) {
    const [mark, name = '', ...rest] = line.trimEnd().split(' ');
    if (mark === MARK) said.set(name, [...(said.get(name) ?? []), rest.join(' ')]);
  }
  const cpu = cpuTimes(said.get('cpu')?.[0]);
  const passed = cpu && before ? cpu.total - before.total : 0;
  const idle = numberIn(said.get('top'), /([\d.]+)% idle/);
  // A counter that went back belongs to a host that started again.
  const cpuPct = passed > 0 ? (100 * ((cpu?.busy ?? 0) - (before?.busy ?? 0))) / passed : null;
  const shown = cpuPct ?? (idle === null ? null : 100 - idle);

  const total = times(numberIn(said.get('memory'), /^MemTotal:\s+(\d+) kB/), 1_024);
  const free = times(numberIn(said.get('memory'), /^MemAvailable:\s+(\d+) kB/), 1_024);
  // The name of a file system can have spaces, so the numbers are found from the percentage.
  const disk = said.get('disk');
  return {
    cpu,
    metrics: {
      cpuPct: shown === null ? null : percent(shown),
      memUsedBytes: less(total, free) ?? macMemory(said.get('pages')),
      memTotalBytes: total ?? numberIn(said.get('memsize'), /^(\d+)$/),
      diskFreeBytes:
        times(numberIn(disk, /\s\d+\s+\d+\s+(\d+)\s+\d+%/), 1_024) ??
        numberIn(said.get('drive'), /^(\d+) /),
      diskTotalBytes:
        times(numberIn(disk, /\s(\d+)\s+\d+\s+\d+\s+\d+%/), 1_024) ??
        numberIn(said.get('drive'), /^\d+ (\d+)$/),
      load1: numberIn(said.get('load'), /^(?:\{ )?([\d.]+)/),
      at,
    },
  };
}
