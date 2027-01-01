import { mkdirSync, promises as fsp, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FakeClock } from '../../kernel';
import { tempDir } from '../../kernel/testing';
import { rootsGuard } from '../guard';
import { fakeSpawner } from '../testing';
import { createLocalWorkspace } from './local-workspace';
import { purgeTrash } from './tree-ops';

/** A fixture `/proc` with one listener (port 5173) held by pid 101, a child of pid 100. */
export function fakeProc(dir: string): string {
  const proc = join(dir, 'proc');
  mkdirSync(join(proc, 'net'), { recursive: true });
  const header =
    '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n';
  writeFileSync(
    join(proc, 'net', 'tcp'),
    `${header}   0: 0100007F:1435 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 777 1\n` +
      `   1: 0100007F:2328 00000000:0000 01 00000000:00000000 00:00000000 00000000  1000        0 778 1\n`,
  );
  writeFileSync(join(proc, 'net', 'tcp6'), header);
  for (const [pid, ppid] of [
    [100, 1],
    [101, 100],
    [200, 1],
  ] as const) {
    mkdirSync(join(proc, String(pid), 'fd'), { recursive: true });
    writeFileSync(join(proc, String(pid), 'stat'), `${pid} (node) S ${ppid} ${pid} ${pid}`);
  }
  symlinkSync('socket:[777]', join(proc, '101', 'fd', '3'));
  symlinkSync('socket:[999]', join(proc, '200', 'fd', '3'));
  return proc;
}

/** The local workspace in folders of its own. Its processes are scripted, its files are real. */
export function localFixture() {
  const dir = tempDir();
  const root = join(dir.path, 'root');
  const outside = join(dir.path, 'outside');
  const denied = join(dir.path, 'home', '.ssh');
  const trashDir = join(dir.path, 'data', 'trash');
  for (const d of [root, outside, denied]) mkdirSync(d, { recursive: true });
  const clock = new FakeClock();
  const { spawner, children } = fakeSpawner(() => undefined);
  let n = 0;
  const ws = createLocalWorkspace({
    guard: rootsGuard({ readRoots: [], writeRoots: [root], denylist: [denied] }),
    clock,
    token: () => (n += 1).toString(16).padStart(8, '0'),
    trashDir,
    sandbox: 'active',
    spawner,
    procRoot: fakeProc(dir.path),
  });
  return {
    ws,
    root,
    outside,
    denied,
    trashDir,
    clock,
    children,
    files: fsp,
    purge: (ms: number) => purgeTrash(trashDir, clock.now() + ms, 7),
    pass: (ms: number) => clock.advance(ms),
    cleanup: dir.cleanup,
  };
}
