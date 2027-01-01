import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, vi } from 'vitest';
import type { Clock } from '../../kernel';
import { createExternalRuntimes, type AdapterDeps, type ExternalStart } from '../../runtimes';
import { createLocalWorkspace, rootsGuard } from '..';
import { superviseRuntime, type RuntimeChannel } from './pipe';

/** Connect the real adapter to one isolated host with no helper, login or tool bridge. */
export function noHelperRuntime(dir: string, clock: Clock, open: () => Promise<RuntimeChannel>) {
  const workspace = createLocalWorkspace({
    guard: rootsGuard({ writeRoots: [dir], readRoots: [], denylist: [] }),
    clock,
    trashDir: join(dir, 'trash'),
    sandbox: 'unavailable',
    token: () => 'fixture',
  });
  const start: ExternalStart = {
    sessionId: 's',
    agentId: 'a',
    credentialId: null,
    installation: 'claude-cli',
    drive: 'ssh-channel',
    hostId: 'peer',
    workspace: {
      ...workspace,
      target: { kind: 'host', hostId: 'peer' },
      async spawn(argv, opts) {
        expect(opts).toMatchObject({
          streaming: true,
          owner: 'runtime',
          stdin: 'pipe',
          stdoutOnly: true,
          cwd: dir,
          env: {},
        });
        expect(argv[0]).toBe('/fixture');
        expect(argv[argv.indexOf('--permission-mode') + 1]).toBe('plan');
        expect(argv).not.toContain('--permission-prompt-tool');
        expect(readFileSync(join(dir, 'mcp.json'), 'utf8')).toBe('{"mcpServers":{}}');
        expect(readFileSync(join(dir, 'settings.json'), 'utf8')).toBe('{}');
        return superviseRuntime(await open(), clock, opts.signal);
      },
    },
    cwd: dir,
    model: { slug: 'fixture', effort: null },
    instructions: 'fixture',
    permissionMode: 'plan',
    signal: new AbortController().signal,
    bridge: null,
  };
  const lifecycle = vi.fn<AdapterDeps['lifecycle']>();
  const registry = createExternalRuntimes({
    clock,
    lifecycle,
    uuid: () => '12345678-1234-4234-8234-123456789abc',
    limits: () => ({ maxProcesses: 1, idleProcessMinutes: 1, turnCapMinutes: 1 }),
    launch: async () => ({
      argv: ['/fixture'],
      env: {},
      mediation: 'none',
      sandboxed: false,
      oneShot: false,
      steer: false,
      effort: false,
      revision: 'fixture',
      fullAccessAuthorized: false,
    }),
    scratch: async () => ({ dir, close: async () => {} }),
    capabilities: vi.fn(),
    oneShotStart: vi.fn(),
    riskClasses: vi.fn(),
    permission: vi.fn(),
    clientTool: vi.fn(),
    established: vi.fn(),
    finished: vi.fn(),
  });
  const expectExit = () =>
    vi.waitFor(() => {
      expect(lifecycle.mock.calls.map(([, event]) => event.type)).toEqual(['started', 'exited']);
    });
  return { registry, rt: registry.get('claude-cli'), start, expectExit };
}

export const resistant = `
trap '' HUP TERM
(trap '' TERM HUP; exec sleep 24) &
child=$!
: > started
wait "$child"
`;

export const interruptible = `
trap 'printf "term\\n" >> observed' TERM
(trap '' TERM HUP; exec sleep 24) &
child=$!
: > started
while IFS= read -r line; do
  case "$line" in
    *control_request*interrupt*) printf "interrupt\\n" >> observed ;;
  esac
done
wait "$child"
`;
