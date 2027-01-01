import { createReadStream } from 'node:fs';
import { basename, join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createIdGenerator, FakeClock } from '../../kernel';
import { managedRuntimePin } from '../../mcp';
import { fakeBuilds, smallBundle } from '../../../../test/fixtures/folder-host';
import { sshHost, type SshHost } from '../../../../test/fixtures/ssh-host';
import {
  buildImage,
  describeSsh,
  startSshContainer,
  type SshContainer,
} from '../../../../test/ssh-container';
import { createHostInstaller } from './installer';

/**
 * The archives of the vendors on a plain Debian (L24b §5.34, L29 §5.10). A release downloads them to
 * check their hashes, and names their folder here. Nothing is fetched by this test.
 */
const ARCHIVES = process.env['KODA_RUNTIME_ARCHIVES'];
const NS = 'ABCDEFGHJKMNPQRSTVWXYZ2345';

describeSsh('the pinned runtimes of MCP servers', () => {
  let container: SshContainer;
  let host: SshHost;
  beforeAll(async () => {
    if (ARCHIVES === undefined) return;
    container = await startSshContainer({ image: await buildImage('host') });
    host = await sshHost(container, 'dev', NS);
  }, 600_000);
  afterAll(async () => {
    host?.end();
    await container?.close();
  });

  it.skipIf(ARCHIVES === undefined).each(['node', 'uv'] as const)(
    'start on a plain system: %s',
    async (kind) => {
      const { version, bytes, sha256, url } = managedRuntimePin(kind, { os: 'linux', arch: 'x64' });
      const builds = fakeBuilds(smallBundle());
      const installer = createHostInstaller({ builds, ids: createIdGenerator(new FakeClock()) });
      // The container has no network, so they come over the connection.
      const { program } = await installer.ensureRuntime(
        host,
        { kind, version, size: bytes, sha256, url },
        () => Promise.resolve(createReadStream(join(ARCHIVES ?? '', basename(url)))),
        { signal: new AbortController().signal },
      );
      const npm = `${program.replace('bin/node', '')}lib/node_modules/npm/bin/npm-cli.js`;
      const says = await container.run(
        kind === 'node' ? [program, npm, '--version'] : [program, '--version'],
        { user: 'dev' },
      );
      expect(says).toMatch(kind === 'node' ? /^\d+\.\d+\.\d+\s*$/ : `uv ${version}`);
    },
    120_000,
  );
});
