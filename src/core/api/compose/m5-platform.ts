import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';
import { McpDraftSchema, McpScopeSchema } from '@koda/contracts/entities/mcp';
import { KodaError } from '../../kernel';
import type { McpLauncherDeps, RuntimeTarget } from '../../mcp';
import { createProcesses, type SpawnRequest, type ProcessSpawner } from '../../processes';
import {
  BASE_ENV,
  PLATFORM_ENV,
  CONSUMER_ENV,
  inheritedEnvironment,
  isNeverPassed,
} from '../../secrets';
import type { Blobs } from '../../storage';
import { isWithin } from '../../workspace';
import { keptRuntimes } from './m10-kept-runtimes';
import { createMcpLocks, mcpStoragePaths } from './m5-storage';
import type { ProcessesArea } from './processes';
import type { Kernel } from './types';

function productVersion() {
  try {
    return readFileSync('/System/Library/CoreServices/SystemVersion.plist', 'utf8');
  } catch {
    return '';
  }
}
export function runtimeTarget(
  platform: string,
  arch: string,
  product = productVersion,
  exists = existsSync,
): RuntimeTarget {
  if (arch !== 'x64' && arch !== 'arm64') throw new KodaError('mcp.runtime_missing');
  if (platform === 'win32') return { os: platform, arch };
  if (platform === 'darwin')
    return {
      os: platform,
      arch,
      macOSVersion: /<key>ProductVersion<\/key>\s*<string>([0-9.]+)<\/string>/.exec(product())?.[1],
    };
  if (platform !== 'linux') throw new KodaError('mcp.runtime_missing');
  const loader = arch === 'x64' ? 'x86_64' : 'aarch64';
  return { os: exists('/lib/ld-musl-' + loader + '.so.1') ? 'linux-musl' : 'linux', arch };
}

function invalid(): never {
  throw new KodaError('mcp.invalid_config');
}
const field = McpDraftSchema.shape.env.unwrap().element.shape.key;
function forbidden(name: string) {
  const upper = name.toUpperCase();
  return (
    upper.startsWith('KODA_') ||
    upper === '__PROTO__' ||
    isNeverPassed(upper) ||
    CONSUMER_ENV['copilot-rpc'].some((key) => key === upper)
  );
}
function allowedNames(request: SpawnRequest, platform: string) {
  const allowed = new Set<string>([
    ...BASE_ENV,
    ...(PLATFORM_ENV[platform] ?? []),
    ...CONSUMER_ENV['mcp-stdio'],
  ]);
  for (const key of request.mcpEnvKeys ?? []) {
    if (!field.safeParse(key).success || forbidden(key) || /^(TEMP|TMP|TMPDIR)$/i.test(key))
      invalid();
    allowed.add(key);
  }
  return allowed;
}
export function checkMcpEnvironment(request: SpawnRequest, platform: string) {
  if (request.owner !== 'mcp' || request.runId !== null || request.stepId !== null) invalid();
  const allowed = allowedNames(request, platform);
  for (const key of Object.keys(request.env)) {
    if (!allowed.has(key) || forbidden(key)) invalid();
  }
}
function mcpSpawner(k: Kernel, area: ProcessesArea): ProcessSpawner {
  const dedicated = createProcesses({
    db: k.db,
    ids: k.ids,
    clock: k.clock,
    bootId: k.facts.bootId,
    logger: k.logger.child({ module: 'mcp' }),
    envPolicy: { isAllowedName: (name) => !forbidden(name) },
    disclaim: k.ports.disclaim,
    winsup: k.ports.winsup,
  });
  dedicated.setConfiner(area.sandbox);
  return {
    async spawn(request) {
      if (area.killEngaged()) throw new KodaError('guardrail.killed');
      checkMcpEnvironment(request, process.platform);
      // Package managers and container engines can make requests outside the Core transport.
      const kept = __KODA_TEST_HOOKS__ && k.overrides.connections?.installers !== true;
      if (kept && request.stdin === 'ignore') throw new KodaError('mcp.install_failed');
      return dedicated.spawner.spawn(request);
    },
  };
}
function localProjects(projects: McpLauncherDeps['projects'], home: string) {
  return projects().filter(({ id, path }) => {
    if (!isAbsolute(path) || !McpScopeSchema.safeParse({ kind: 'project', id }).success)
      return false;
    try {
      const real = realpathSync.native(path);
      if (relative(path, real) !== '' || !statSync(real).isDirectory()) return false;
      return !__KODA_TEST_HOOKS__ || isWithin(real, home);
    } catch {
      return false;
    }
  });
}
export function buildMcpPlatform(
  k: Kernel,
  area: ProcessesArea,
  blobs: Blobs,
  projects: McpLauncherDeps['projects'] = () => [],
) {
  const { root, logs } = mcpStoragePaths(k);
  const home = __KODA_TEST_HOOKS__ ? join(root, 'test-home') : k.ports.osUser.homeDir;
  if (!home || !isAbsolute(home)) throw new KodaError('storage.dir_unavailable');
  const source = __KODA_TEST_HOOKS__
    ? { PATH: '', SystemRoot: process.env.SystemRoot }
    : process.env;
  const env = inheritedEnvironment({ source, platform: process.platform });
  env.HOME = home;
  if (process.platform === 'win32') env.USERPROFILE = home;
  const { platform, arch } = k.ports.runtime;
  return {
    root,
    logs,
    home,
    env,
    clock: k.clock,
    locks: createMcpLocks(k.db, blobs),
    target: runtimeTarget(platform, arch ?? process.arch),
    sandbox: area.sandbox,
    mcpSpawner: mcpSpawner(k, area),
    ...(k.config.hostNamespace === undefined ? {} : { kept: keptRuntimes(k.opened.layout.root) }),
    preferManaged: () => k.settings.get('mcp.runtime.preferManaged') === true,
    ...(__KODA_TEST_HOOKS__ ? { importRoot: home } : {}),
    projects: () => localProjects(projects, home),
    openEgress: (serverId: string, hosts: readonly string[]) =>
      area.egress.openMcp({ serverId, hosts: __KODA_TEST_HOOKS__ ? [] : hosts }),
  };
}
