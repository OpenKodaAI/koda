import type { LocalWorkspaceDeps } from '../../src/core/workspace';
import { fakeSpawner } from '../../src/core/workspace/testing';

export function silentWindowsSampler() {
  const { children, spawner } = fakeSpawner(() => {});
  function withSampler(opts: LocalWorkspaceDeps): LocalWorkspaceDeps {
    const original = opts.spawner;
    return {
      ...opts,
      platform: 'win32',
      spawner: {
        spawn: (request) =>
          original && (request.pty || !/powershell\.exe$/i.test(request.command))
            ? original.spawn(request)
            : spawner.spawn(request),
      },
    };
  }
  return { withSampler, children };
}
