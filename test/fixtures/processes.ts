import { execFileSync, spawn } from 'node:child_process';
import { existsSync, rmSync, writeFileSync } from 'node:fs';

/** Whether a process has ended, also when nobody has asked for its result yet. */
export function gone(pid: number): boolean {
  try {
    return execFileSync('ps', ['-o', 'stat=', '-p', String(pid)])
      .toString()
      .startsWith('Z');
  } catch {
    return true;
  }
}

/**
 * A process that stands for one inside the test. Who ends it is told by `asked`, and it goes when
 * the test says that the one it stands for is over.
 */
export function standIn(mark: string) {
  writeFileSync(mark, '');
  const script = `trap ': > "$1.asked"' TERM
while [ -e "$1" ]; do sleep 0.05 & wait $!; done`;
  const child = spawn('/bin/sh', ['-c', script, 'sh', mark], { detached: true, stdio: 'ignore' });
  child.unref();
  return {
    pid: child.pid ?? 0,
    asked: () => existsSync(`${mark}.asked`),
    over: () => rmSync(mark, { force: true }),
  };
}
