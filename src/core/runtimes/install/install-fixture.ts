import { beforeEach, afterEach, vi } from 'vitest';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { fixture, caller } from './fixture';
import { tempDir } from '../../kernel/testing';
import type { Secrets } from '../../secrets';
import type { SignInCommand } from '../../terminals';
import { createRuntimeInstalls, type InstallDeps } from './index';

export const kind = 'claude-cli';

export function installFixture<T extends Parameters<typeof fixture>[0] & { close(): void }>(
  migratedTestDb: () => T,
) {
  let t: T,
    secrets: Secrets,
    dir: ReturnType<typeof tempDir>,
    deps: InstallDeps,
    installs: ReturnType<typeof createRuntimeInstalls>;
  const terminal = vi.fn(async (_cmd: SignInCommand) => ({
    id: t.ids.next('trm'),
    exited: new Promise<number>(() => {}),
  }));
  function peer(version = '2.1.351', code = 0, help = '--effort auth status') {
    const path = join(dir.path, 'claude');
    writeFileSync(
      path,
      `#!/bin/sh
case "$1" in
 --version) echo "${version} (Claude Code)";;
 --help) echo "${help}";;
 auth) test -z "$NOT_ALLOWED" || exit 8; echo '{"loggedIn":true,"email":"a@example.test"}'; exit ${code};;
esac
`,
      { mode: 0o700 },
    );
    return path;
  }
  beforeEach(async () => {
    t = migratedTestDb();
    dir = tempDir();
    ({ deps, secrets } = await fixture(t, dir, terminal));
    installs = createRuntimeInstalls(deps);
  });
  afterEach(() => {
    installs?.close();
    secrets.close();
    dir.cleanup();
    t.close();
    terminal.mockClear();
  });
  const detect = () => installs.service.detect({ kind }, caller);
  const flag = (enabled = true) =>
    installs.service.setFlag({ kind, enabled, disclosureVersion: 1 }, caller);
  const login = async (isolated = true) =>
    (await installs.service.addLogin({ runtime: kind, isolated }, caller)).value.credentialId;

  function changeDiscovery(discovery: 'disabled' | 'path' | 'system') {
    installs.close();
    installs = createRuntimeInstalls({ ...deps, discovery });
  }
  return () => ({
    t,
    deps,
    secrets,
    dir,
    installs,
    terminal,
    peer,
    detect,
    flag,
    login,
    changeDiscovery,
  });
}
