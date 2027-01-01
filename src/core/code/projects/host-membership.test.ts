import { win32 } from 'node:path';
import { expect, it } from 'vitest';
import { FakeClock } from '../../kernel';
import type { Workspace, WorkspaceStat } from '../../workspace';
import { hostMembership } from './host-membership';

it('R5620: knows the folders of a Windows host that said what it is after the project was opened', async () => {
  const root = 'C:\\Users\\ada\\app';
  const stat = { kind: 'dir', size: 0 } as WorkspaceStat;
  // A new host is taken for a Linux one until its first connection.
  const workspace = {
    platform: 'linux' as Workspace['platform'],
    realpath: (path: string) => Promise.resolve(win32.normalize(path)),
    lstat: () => Promise.resolve(stat),
    readFile: () => Promise.reject(new Error('no file is read')),
  };
  const membership = hostMembership(workspace, new FakeClock(0));
  workspace.platform = 'win32';
  await expect(membership.gitDir(root, root)).resolves.toBe(`${root}\\.git`);
});
