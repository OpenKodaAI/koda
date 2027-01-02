import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { HostJobProgress } from '@koda/contracts/entities/hosts';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { POLL } from './m4-fixture';
import { mirrorPair } from './m10-mirror-fixture';

/** A host that no bundle is built for takes Koda on its own Node, after a yes (L24b §5.29). */

const open = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));
const NEW = '9.9.9-test';
const TIME = { timeout: 60_000 };
const REFUSED = { code: 'host.portable_ack_required' };

/** The bundle of the fixture, as the one for the Node of a host is. */
function withoutNode(path: string): Buffer {
  const dir = `${path}.d`;
  mkdirSync(dir);
  execFileSync('tar', ['-xzf', path, '-C', dir]);
  rmSync(join(dir, 'bin/node'));
  execFileSync('tar', ['-czf', path, '-C', dir, 'app', 'bin']);
  return readFileSync(path);
}

/** The host is a FreeBSD. The release has one bundle, and that one is for every other system. */
function freeBsd(resources: string): void {
  const bin = join(dirname(resources), 'bin');
  const program = (name: string, body: string) =>
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  program('uname', 'case $1 in -m) echo amd64 ;; *) echo FreeBSD ;; esac');
  program(
    'node',
    `[ ! -e "$HOME/no-node" ] || exit 1; case $* in *--version) echo v24.12.0 ;; esac`,
  );
  program('script', 'exit 0');
  const manifest = join(resources, 'build-manifest.json');
  const { coreBundles } = JSON.parse(readFileSync(manifest, 'utf8')) as { coreBundles: object };
  const [known] = Object.values(coreBundles) as { url: string }[];
  const release = withoutNode(join(bin, 'release.tar.gz'));
  const sha256 = createHash('sha256').update(release).digest('hex');
  const portable = { url: known?.url, size: release.length, sha256 };
  writeFileSync(manifest, JSON.stringify({ coreBundles: { portable } }));
}
const there = () => open({ installed: null, offline: true, resources: freeBsd });
type There = Awaited<ReturnType<typeof there>>;

const install = ({ t, p }: There, portableAckVersion?: number) =>
  t.client.hosts.installCore({
    id: p.id,
    ...(portableAckVersion === undefined ? {} : { portableAckVersion }),
  });
async function end({ t }: There, jobId: string): Promise<HostJobProgress | undefined> {
  const seen: HostJobProgress[] = [];
  for await (const frame of await t.client.hosts.job({ jobId })) {
    if (frame.type === 'items') seen.push(...frame.items);
    if (frame.type === 'end') break;
  }
  return seen.at(-1);
}
/** The first look at a host is due at once, by the clock of the desktop. */
const needs = async ({ t, p }: There) => {
  t.clock.advance(1);
  return (await t.client.hosts.get({ id: p.id })).capabilities?.portable;
};

describe.skipIf(process.platform === 'win32')('a host that no bundle is built for', TIME, () => {
  it('L24b §5.29: a message brings no Koda there, and the yes of a person does', async () => {
    const h = await there();
    const { p } = h;
    await p.trust();
    await expect.poll(() => needs(h), POLL).toEqual({ node: true, script: true });
    const { runId } = await h.send(await h.talk(), 'Hello');
    await h.until(() => p.core().error).toBe('host.portable_ack_required');
    expect(p.core()).toMatchObject({ state: 'none', version: null });
    // No yes, and a yes to another text.
    await expect(install(h)).rejects.toMatchObject(REFUSED);
    await expect(install(h, 2)).rejects.toMatchObject(REFUSED);
    expect(p.lines('downloads')).toEqual([]);

    const { jobId } = (await install(h, 1)).value;
    expect(await end(h, jobId)).toEqual({ step: 'start', pct: 100, done: true });
    expect(p.core()).toEqual({ state: 'installed', version: NEW, error: null });
    await h.until(() => h.run(runId)?.status).toBe('completed');
    // The yes is the installation. Setting it up again asks no more.
    expect(await end(h, (await install(h)).value.jobId)).toMatchObject({ step: 'start', pct: 100 });
  });

  it('L24b §5.29: a Node that does not fit is named, and the next try sees the new one', async () => {
    const h = await there();
    const { p } = h;
    writeFileSync(join(p.home, 'no-node'), '');
    await p.trust();
    await expect.poll(() => needs(h), POLL).toEqual({ node: false, script: true });
    expect(await end(h, (await install(h, 1)).value.jobId)).toEqual({
      ...{ step: 'inspect', pct: null, done: true },
      error: { code: 'host.unsupported_platform', params: { node: '24', reason: 'node' } },
    });
    // The card names the Node. "This system is not supported" would be wrong beside it.
    expect(p.core()).toEqual({ state: 'install_failed', version: null, error: null });
    expect(p.lines('downloads')).toEqual([]);
    rmSync(join(p.home, 'no-node'));
    expect(await end(h, (await install(h, 1)).value.jobId)).toMatchObject({ pct: 100, done: true });
    // It asks again after an install, so the card is right without a new connection.
    await expect.poll(() => needs(h), POLL).toEqual({ node: true, script: true });
  });

  it('L24b §5.29: a machine that was set up again asks again, also when Koda is known there', async () => {
    const h = await there();
    const { p } = h;
    await p.trust();
    await end(h, (await install(h, 1)).value.jobId);
    await p.reaches('linked');
    p.server.link.cut();
    await expect.poll(() => p.hosts.state(p.id), POLL).not.toBe('online');
    p.kill();
    rmSync(join(p.home, '.koda'), { recursive: true });
    const before = p.starts().length;
    p.server.link.restore();
    await h.t.client.hosts.connect({ id: p.id });
    await p.hosts.reaches(p.id, 'online');
    // Setting it up is a button that needs no answer on another host.
    expect(await end(h, (await install(h)).value.jobId)).toMatchObject({ error: REFUSED });
    expect(p.core()).toMatchObject({ version: NEW, error: 'host.portable_ack_required' });
    expect(p.starts()).toHaveLength(before);
    expect(await end(h, (await install(h, 1)).value.jobId)).toMatchObject({ pct: 100, done: true });
    expect(p.core()).toEqual({ state: 'installed', version: NEW, error: null });
  });
});
