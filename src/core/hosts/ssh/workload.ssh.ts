import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it, onTestFinished } from 'vitest';
import {
  buildImage,
  describeSsh,
  startSshContainer,
  type SshContainer,
} from '../../../../test/ssh-container';
import { record } from '../../../../test/fixtures/perf-record';
import { sample } from '../../../../test/fixtures/timing';
import { migratedTestDb } from '../../db/testing';
import { realClock } from '../../kernel';
import { createHostFiles } from '../posix/files';
import { hostRig } from '../registry/testing';

/**
 * L27 B26: what a person waits for on a host, against OpenSSH in a container on this computer. The
 * numbers are reported and fail nothing (R4569), because a shared runner is no measure.
 */

const ONE = 1024 * 1024;

describeSsh('The speed of a host (L27 B26)', () => {
  let container: SshContainer;
  beforeAll(async () => {
    container = await startSshContainer({ image: await buildImage('host') });
  }, 600_000);
  afterAll(() => container?.close());

  function open() {
    const t = migratedTestDb();
    const rig = hostRig(t);
    writeFileSync(rig.keyPath, container.key.privateKey, { mode: 0o600 });
    const { host: address, port } = container.link;
    const id = rig.add('box', { address, port, username: 'dev' });
    rig.trust(id, { hostKey: { ...rig.pair, fingerprint: container.hostFingerprint } });
    const close = () => {
      rig.links.stop();
      t.close();
    };
    onTestFinished(close);
    return { connect: () => rig.links.need(id) };
  }

  it(
    'says how long a connection, an empty command and 1 MiB take',
    { timeout: 300_000 },
    async () => {
      const rigs = Array.from({ length: 21 }, open);
      let next = 0;
      const connect = await sample(20, () => rigs[next++]!.connect());

      const link = await rigs[0]!.connect();
      const command = await sample(50, async () => {
        const channel = await link.exec('true', { class: 'short' });
        channel.stdout.resume();
        channel.stderr.resume();
        expect(await channel.exited).toMatchObject({ code: 0 });
      });

      const help = { replace: () => Promise.resolve(), isFull: () => Promise.resolve(false) };
      const files = createHostFiles(link, help, realClock);
      await files.create('/tmp/one-mib', randomBytes(ONE), 0o600);
      const read = await sample(30, async () => {
        expect(await files.read('/tmp/one-mib', { offset: 0, length: ONE })).toHaveLength(ONE);
      });

      for (const [id, { p95, median }, n] of [
        ['B26.connect', connect, 20],
        ['B26.exec', command, 50],
        ['B26.read', read, 30],
      ] as const)
        record(id, p95 ?? Number.NaN, n, { median: median ?? Number.NaN, server: link.server });
    },
  );
});
