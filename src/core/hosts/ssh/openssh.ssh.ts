import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it, onTestFinished } from 'vitest';
import {
  buildImage,
  describeSsh,
  startSshContainer,
  type SshContainer,
} from '../../../../test/ssh-container';
import { migratedTestDb } from '../../db/testing';
import { probeHost } from '../probe';
import { hostRig } from '../registry/testing';
import type { HostChannel } from '../ports';

/** The links of B1 against OpenSSH itself, where the server inside the tests cannot speak for it. */

async function read(channel: HostChannel): Promise<Buffer> {
  const chunks: Buffer[] = [];
  channel.stderr.resume();
  for await (const chunk of channel.stdout) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

describeSsh('A link to OpenSSH (L24b §4.1, §5.1)', () => {
  let container: SshContainer;
  beforeAll(async () => {
    container = await startSshContainer({
      image: await buildImage('host'),
      // A server of a provider that is stricter than the default, and that changes keys often.
      sshd: ['MaxSessions 2', 'RekeyLimit 1M'],
    });
  }, 600_000);
  afterAll(() => container?.close());

  function open() {
    const t = migratedTestDb();
    const rig = hostRig(t);
    onTestFinished(() => {
      rig.links.stop();
      t.close();
    });
    writeFileSync(rig.keyPath, container.key.privateKey, { mode: 0o600 });
    const { host: address, port } = container.link;
    return { t, rig, id: rig.add('box', { address, port, username: 'dev' }) };
  }
  async function online() {
    const { t, rig, id } = open();
    rig.trust(id, { hostKey: { ...rig.pair, fingerprint: container.hostFingerprint } });
    return { t, rig, id, link: await rig.links.need(id) };
  }

  it('L24b AC 1: shows the key that ssh-keygen prints and goes no further', async () => {
    const { rig, id } = open();
    await expect(rig.links.need(id)).rejects.toMatchObject({ code: 'host.untrusted_key' });
    expect(rig.links.status(id).state).toBe('awaiting_trust');
    expect(rig.links.shown(id)).toMatchObject({
      alg: 'ssh-ed25519',
      sha256: container.hostFingerprint,
    });
  });

  it('signs in, knows the platform and reads what the host can do', async () => {
    const { t, link } = await online();
    expect(link).toMatchObject({
      platform: 'posix',
      server: expect.stringMatching(/^OpenSSH_/) as string,
    });
    const facts = await probeHost(link, t.clock);
    expect(facts).toMatchObject({ platform: 'posix', arch: 'x86_64', shell: '/bin/sh' });
  });

  it('spreads commands over connections when the server allows two sessions on each', async () => {
    const { link } = await online();
    const before = container.link.total();
    const channels = await Promise.all(
      Array.from({ length: 6 }, () => link.exec('cat', { class: 'long' })),
    );
    expect(container.link.total() - before).toBeLessThanOrEqual(3);
    const texts = channels.map(async (channel, at) => {
      channel.stdin.end(`line ${at}`);
      return (await read(channel)).toString();
    });
    expect(await Promise.all(texts)).toEqual(channels.map((_, at) => `line ${at}`));
  });

  it('stays up and loses nothing while the server changes the keys', async () => {
    const { rig, id, link } = await online();
    const sent = randomBytes(8 * 1024 * 1024);
    const channel = await link.exec('cat', { class: 'long' });
    channel.stdin.end(sent);
    const got = await read(channel);
    expect(got.length).toBe(sent.length);
    expect(got.equals(sent)).toBe(true);
    expect(await channel.exited).toMatchObject({ code: 0 });
    expect(rig.links.status(id).state).toBe('online');
  });
});
