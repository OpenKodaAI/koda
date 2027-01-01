import { execFileSync } from 'node:child_process';
import type { ElectronApplication } from '@playwright/test';
import { supervisor } from '../../e2e/electron/launch';

const read = (app: ElectronApplication) =>
  app.evaluate(({ app: electron }) =>
    electron.getAppMetrics().map(({ pid, type, name, serviceName, cpu, memory }) => ({
      pid,
      type,
      name: name ?? serviceName ?? type,
      seconds: cpu.cumulativeCPUUsage ?? 0,
      mb: memory.workingSetSize / 1_024,
    })),
  );

/** Share of one processor over a time: the most each kind of process may take is in L27 §5.2. */
export async function cpu(app: ElectronApplication, ms: number) {
  const core = (await supervisor(app)).pid;
  const before = new Map((await read(app)).map((item) => [item.pid, item.seconds]));
  const from = performance.now();
  await new Promise((done) => setTimeout(done, ms));
  const after = await read(app);
  const seconds = (performance.now() - from) / 1_000;
  const share = (of: (item: (typeof after)[number]) => boolean) =>
    (after.filter(of).reduce((sum, item) => sum + item.seconds - (before.get(item.pid) ?? 0), 0) /
      seconds) *
    100;
  return {
    core: share(({ pid }) => pid === core),
    main: share(({ type }) => type === 'Browser'),
    renderer: share(({ type }) => type === 'Tab'),
  };
}

/** L27 §5.2, scope of B13. The names of processes that Electron does not start by itself. */
const APART: readonly [name: string, pattern: RegExp, budget: number | null][] = [
  ['embedding worker', /embedder-worker/, 250],
  ['PTY host', /pty-host|Koda PTY/, null],
  ['computer-use driver', /computer-driver/, null],
  ['browser of an agent', /headless_shell|--remote-debugging/, null],
  ['MCP server', /mcp/, null],
  ['agent CLI', /(?:claude|codex|gemini)\b/, null],
];

const isApart = (command: string) => APART.find(([, pattern]) => pattern.test(command));

/** Resident memory in MB of a process, or what Electron says on Windows. */
function resident(pid: number, fallback: number): number {
  if (process.platform === 'win32') return fallback;
  return (
    Number(execFileSync('ps', ['-o', 'rss=', '-p', String(pid)], { encoding: 'utf8' })) / 1_024
  );
}

function children(root: number): { pid: number; command: string }[] {
  if (process.platform === 'win32') return [];
  const rows = execFileSync('ps', ['-eo', 'pid=,ppid=,args='], { encoding: 'utf8' })
    .split('\n')
    .flatMap((line) => {
      const [, pid, parent, command = ''] = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line) ?? [];
      return pid && parent ? [{ pid: Number(pid), parent: Number(parent), command }] : [];
    });
  const found: { pid: number; command: string }[] = [];
  const add = (parent: number) => {
    for (const row of rows.filter((item) => item.parent === parent)) {
      found.push(row);
      add(row.pid);
    }
  };
  add(root);
  return found;
}

export async function memory(app: ElectronApplication) {
  const core = (await supervisor(app)).pid;
  const known = await read(app);
  const main = known.find(({ type }) => type === 'Browser')?.pid ?? 0;
  const tree = children(main);
  // The name that Electron gives a process of its own is not in the command line of it.
  const nameOf = new Map(known.map(({ pid, name }) => [pid, name]));
  const full = ({ pid, command }: { pid: number; command: string }) =>
    `${command} ${nameOf.get(pid) ?? ''}`;
  const apartPids = new Set(tree.filter((item) => isApart(full(item))).map(({ pid }) => pid));
  const counted = known
    .filter(({ pid }) => !apartPids.has(pid))
    .map(({ pid, type, name, mb }) => ({
      name: pid === core ? 'Core' : type === 'Utility' ? name : type,
      mb: resident(pid, mb),
    }));
  const apart = APART.map(([name, pattern, budget]) => ({
    name,
    budget,
    mb: tree
      .filter((item) => pattern.test(full(item)))
      .reduce((sum, { pid }) => sum + resident(pid, 0), 0),
  }));
  return { counted, apart };
}
