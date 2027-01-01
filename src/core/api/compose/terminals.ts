import { isAbsolute } from 'node:path';
import { existsSync } from 'node:fs';
import { KodaError } from '../../kernel';
import type { ProcessSpawner } from '../../processes';
import { buildChildEnv, type SecretRedactor } from '../../secrets';
import type { Blobs } from '../../storage';
import {
  createNodePtyBridge,
  createTerminals,
  type TerminalProjects,
  type TerminalRemote,
} from '../../terminals';
import type { HostTerminals } from './m10-terminals';
import { createLocalWorkspace } from '../../workspace';
import { streamingSpawnerOf } from './streaming-spawner';
import { kodaPorts } from './runner-web';
import { localShell } from './tools';
import type { Kernel } from './types';

export function composeTerminals(
  k: Kernel,
  spawner: ProcessSpawner,
  blobs: Blobs,
  redactor: SecretRedactor,
  projects: () => TerminalProjects,
  remote?: Pick<HostTerminals, 'hosts' | 'workspace' | 'projects'>,
  devices?: TerminalRemote,
) {
  const home = k.ports.osUser.homeDir ?? process.env['HOME'] ?? process.env['USERPROFILE'] ?? '';
  const env = buildChildEnv({
    consumer: 'user-terminal',
    source: process.env,
    platform: process.platform,
    redactor,
  });
  const pty = k.ports.pty ?? createNodePtyBridge(k.clock, env, undefined, k.ports.disclaim);
  const workspace = createLocalWorkspace({
    clock: k.clock,
    guard: () => 'outside_scope',
    token: k.ids.ulid,
    trashDir: k.config.dataDir,
    sandbox: 'unsandboxed',
    helperEnv: env,
    terminalHelperDirectory: k.config.dataDir,
    spawner: streamingSpawnerOf(spawner, process.platform, pty),
  });
  return createTerminals({
    ...k,
    blobs,
    redactor,
    env,
    home,
    projects: () => (remote ? remote.projects(projects()) : projects()),
    excluded: kodaPorts.list,
    testEcho: __KODA_TEST_HOOKS__ && !!k.ports.testCodeHome,
    pty,
    windowsShell: () =>
      localShell('win32', env, (file) => isAbsolute(file) && existsSync(file)).shellPath,
    ...(remote ? { hosts: remote.hosts } : {}),
    ...(devices ? { remote: devices } : {}),
    workspace(hostId, by) {
      if (!hostId) return workspace;
      if (!remote) throw new KodaError('core.no_host');
      return remote.workspace(hostId, by);
    },
  });
}
