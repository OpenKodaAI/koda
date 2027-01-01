import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { feedText, releaseKey } from '../../../test/fixtures/updater/feeds';
import { FEED_MAX_BYTES } from './feed';
import { feedUrl } from './names';
import { FILE, KEY, NAME, once, PAGE, SEQ, setup, tick } from './updates.test-support';
import { CHECK_EVERY_MS, CHECK_SPREAD_MS, FIRST_CHECK_MS } from './updates';
import { STALL_MS } from './downloads';

type Rig = Awaited<ReturnType<typeof setup>>;
const rigs: Rig[] = [];
async function rig(...args: Parameters<typeof setup>): Promise<Rig> {
  const made = await setup(...args);
  rigs.push(made);
  return made;
}
afterEach(() => rigs.splice(0).forEach((one) => one.close()));

const notify = { manifest: { signingTrack: 'unsigned', updateMode: 'notify' } } as const;
const code = (at: Rig) => {
  const state = at.updates.view();
  return state.state === 'error' ? state.error.code : state.state;
};

it('L29 AC 5: a newer version is downloaded and is ready, with the part that has come', async () => {
  const at = await rig();
  at.publish('1.5.0');
  await at.updates.check();
  expect(at.updates.view()).toEqual({
    ...{ mode: 'install', state: 'downloading', version: '1.5.0', pct: 0 },
  });
  await tick();
  at.fake.progress(FILE.byteLength / 2);
  at.fake.finish();
  await tick();
  expect(at.states()).toEqual(['checking', 'downloading', 'downloading', 'ready']);
  expect(at.told[2]).toMatchObject({ pct: 50 });
  expect(at.fake.log).toEqual(['download 1.5.0']);
});

it('L29 AC 5: a version that is found while one is ready takes its place', async () => {
  const at = await rig();
  at.publish('1.5.0');
  await at.updates.check();
  await tick();
  at.fake.finish();
  await tick();
  // The same one again, and an older one that is still newer than the app: the ready one stays.
  await at.updates.check();
  expect(code(at)).toBe('ready');
  at.publish('1.4.5', { seq: SEQ + 1 });
  await at.updates.check();
  expect(at.updates.view()).toMatchObject({ state: 'ready', version: '1.5.0' });
  at.publish('1.6.0', { seq: SEQ + 2 });
  await at.updates.check();
  expect(at.updates.view()).toMatchObject({ state: 'downloading', version: '1.6.0' });
  await tick();
  expect(at.fake.log).toEqual(['download 1.5.0', 'discard', 'download 1.6.0']);
});

it('L29 AC 5: a download that is refused, has no room or stands still leaves nothing', async () => {
  const at = await rig();
  at.publish('1.5.0');
  await at.updates.check();
  await tick();
  at.fake.fail(Object.assign(new Error('full'), { code: 'ENOSPC' }));
  await tick();
  expect(code(at)).toBe('storage.disk_full');
  await at.updates.check();
  await tick();
  at.clock.advance(STALL_MS - 1);
  at.fake.progress(3);
  at.clock.advance(STALL_MS - 1);
  await tick();
  expect(code(at)).toBe('downloading');
  at.clock.advance(1);
  await tick();
  expect(code(at)).toBe('update.network');
  expect(at.fake.log.filter((line) => line === 'discard')).toHaveLength(2);
});

it('L29 AC 6: in notify mode a signed version is offered with the page of Koda, and nothing is fetched', async () => {
  const at = await rig(notify);
  at.publish('1.5.0', { files: { 'Koda-1.5.0-x86_64-unsigned.AppImage': FILE } });
  await at.updates.check();
  const page = `${PAGE}/releases/tag/v1.5.0`;
  expect(at.updates.view()).toEqual({
    ...{ mode: 'notify', state: 'available', version: '1.5.0', notesUrl: page, pageUrl: page },
  });
  expect(at.updates.offeredPage()).toBe(page);
  await expect(at.updates.download()).rejects.toMatchObject({ code: 'update.wrong_mode' });
  expect(() => at.updates.install(() => undefined)).toThrow('update.wrong_mode');
  const url = feedUrl(PAGE, 'stable', { platform: 'linux', arch: 'x64' });
  expect(at.web.asked).toEqual([url, `${url}.minisig`]);
});

const text = feedText('1.5.0', { [NAME]: FILE });
const other = releaseKey('koda0002');
it.each<[string, Parameters<Rig['publish']>[1]]>([
  ['no signature', { signature: null }],
  [
    'the signature of another key',
    { signature: other.sign(Buffer.from(text), `koda-feed stable 1.5.0 ${SEQ}`) },
  ],
  [
    'a signature over other bytes',
    {
      text: text.replace('1.5.0', '1.5.1'),
      signature: KEY.sign(Buffer.from(text), `koda-feed stable 1.5.0 ${SEQ}`),
    },
  ],
  [
    'a comment that the signature does not cover',
    {
      signature: KEY.sign(Buffer.from(text), `koda-feed stable 1.5.0 ${SEQ}`).replace(
        String(SEQ),
        String(SEQ + 9),
      ),
    },
  ],
  ['a comment of another kind', { comment: 'koda 1.5.0 x64 latest-linux.yml' }],
  ['the feed of the other channel', { channel: 'beta', at: 'stable' }],
  ['a comment with another version', { comment: `koda-feed stable 1.6.0 ${SEQ}` }],
  ['the feed of another system', { files: { 'Koda-1.5.0-mac-x64.zip': FILE } }],
  ['the file of another processor', { files: { 'Koda-1.5.0-arm64.AppImage': FILE } }],
  ['a file name with a path', { text: feedText('1.5.0', { [`../../${NAME}`]: FILE }) }],
  [
    'a file name with an address',
    { text: feedText('1.5.0', { [`https://evil.example/${NAME}`]: FILE }) },
  ],
  ['an unsigned package', { files: { 'Koda-1.5.0-x86_64-unsigned.AppImage': FILE } }],
  ['a feed that was signed before this build', { seq: SEQ - 90_000 }],
  ['a feed that is no YAML', { text: '{ a: [' }],
  ['a feed without files', { text: 'version: 1.5.0\n' }],
])('L29 AC 6: refuses %s, and keeps no trace of it', async (_name, more) => {
  const at = await rig();
  at.publish('1.5.0', more);
  await expect(at.updates.check()).rejects.toMatchObject({ code: 'update.verify_failed' });
  expect(code(at)).toBe('update.verify_failed');
  expect(at.fake.log).toEqual([]);
  // A good feed after it is taken, so nothing of the bad one was kept.
  at.publish('1.5.0');
  await at.updates.check();
  expect(code(at)).toBe('downloading');
});

it('L29 AC 6: a feed that was signed earlier than one that was accepted is refused, also after a start', async () => {
  const at = await rig();
  at.publish('1.4.0', { seq: SEQ + 100 });
  await at.updates.check();
  expect(code(at)).toBe('up-to-date');
  at.publish('1.5.0', { seq: SEQ + 99 });
  await expect(at.updates.check()).rejects.toMatchObject({ code: 'update.verify_failed' });
  const later = await rig({ dir: at.dir });
  later.publish('1.5.0', { seq: SEQ + 99 });
  await expect(later.updates.check()).rejects.toMatchObject({ code: 'update.verify_failed' });
  // The same feed once more is no attack.
  later.publish('1.5.0', { seq: SEQ + 100 });
  await later.updates.check();
  expect(code(later)).toBe('downloading');
});

it('L29 AC 7: no feed is no error, and the log says it', async () => {
  const at = await rig();
  await at.updates.check();
  expect(at.updates.view()).toMatchObject({ state: 'up-to-date', mode: 'install' });
  expect(at.lines).toEqual(['there is no stable feed']);
});

it('L29 AC 7: ten per cent are the groups 0 to 9', async () => {
  for (const [bucket, state] of [
    [9, 'downloading'],
    [10, 'up-to-date'],
    [99, 'up-to-date'],
  ] as const) {
    const at = await rig({ bucket });
    at.publish('1.5.0', { staging: 10 });
    await at.updates.check();
    expect(code(at), `group ${bucket}`).toBe(state);
  }
  const at = await rig({ bucket: 0 });
  at.publish('1.5.0', { staging: 0 });
  await at.updates.check();
  expect(code(at)).toBe('up-to-date');
});

it('L29 AC 8: one check asks once for the feed, and nothing asks for it again', async () => {
  const at = await rig();
  const { url } = at.publish('1.5.0');
  const both = [at.updates.check(), at.updates.check()];
  await Promise.all(both);
  await tick();
  // What the server says from now on changes nothing.
  at.publish('1.9.0', { seq: SEQ + 5 });
  at.fake.finish();
  await tick();
  expect(at.updates.view()).toMatchObject({ state: 'ready', version: '1.5.0' });
  expect(at.web.asked).toEqual([url, `${url}.minisig`]);
});

it('L29 AC 10: an equal or older version is never offered', async () => {
  for (const version of ['1.4.0', '1.3.9', '1.4.0-beta.3', '0.9.0']) {
    const at = await rig({
      settings: { auto: true, channel: 'beta' },
      manifest: { channel: 'beta' },
    });
    at.publish(version, { channel: 'beta' });
    await at.updates.check();
    expect(code(at), version).toBe('up-to-date');
  }
});

it('L29 AC 10: a beta comes only to a person who asked for them', async () => {
  const at = await rig({ settings: { auto: false, channel: 'stable' } });
  const beta = at.publish('1.5.0-beta.2', { channel: 'beta' });
  await at.updates.check();
  expect(code(at)).toBe('up-to-date');
  expect(at.web.asked).not.toContain(beta.url);
  // One in the stable feed is a mistake or an attack.
  at.publish('1.5.0-beta.2');
  await expect(at.updates.check()).rejects.toMatchObject({ code: 'update.verify_failed' });
  at.updates.configure({ auto: false, channel: 'beta' });
  const answered = () => expect(code(at)).not.toBe('checking');
  await vi.waitFor(answered);
  expect(at.updates.view()).toMatchObject({ state: 'available', version: '1.5.0-beta.2' });
  // Back again: a beta that waits is not installed any more.
  at.web.routes.clear();
  at.updates.configure({ auto: true, channel: 'stable' });
  await vi.waitFor(answered);
  expect(code(at)).toBe('up-to-date');
});

it('L29 §5.5: without a beta feed there is no beta, which is no error', async () => {
  const at = await rig({ settings: { auto: true, channel: 'beta' } });
  at.publish('1.5.0');
  await at.updates.check();
  expect(code(at)).toBe('up-to-date');
  expect(at.web.asked.every((url) => url.includes('/download/beta-feed/'))).toBe(true);
});

it('L29 §4.1: the version that somebody went back from is not offered until a newer one exists', async () => {
  for (const mode of [{}, notify]) {
    const at = await rig(mode);
    const mark = mode === notify ? '-unsigned' : '';
    const files = (version: string) => ({
      files: { [`Koda-${version}-x86_64${mark}.AppImage`]: FILE },
    });
    await at.memory.setRolledBack('1.5.0');
    at.publish('1.5.0', files('1.5.0'));
    await at.updates.check();
    expect(at.updates.view()).toMatchObject({ state: 'up-to-date', rolledBack: '1.5.0' });
    const later = await rig({ ...mode, dir: at.dir });
    later.publish('1.5.0', files('1.5.0'));
    await later.updates.check();
    expect(later.updates.view()).toMatchObject({ state: 'up-to-date', rolledBack: '1.5.0' });
    later.publish('1.5.1', { ...files('1.5.1'), seq: SEQ + 1 });
    await later.updates.check();
    expect(later.updates.view()).toMatchObject({ version: '1.5.1' });
    expect(later.updates.view()).not.toHaveProperty('rolledBack');
  }
});

it('L29 §4.1: "Install anyway" takes that version', async () => {
  const at = await rig({ settings: { auto: false, channel: 'stable' } });
  await at.memory.setRolledBack('1.5.0');
  at.publish('1.5.0');
  await at.updates.check(true);
  expect(at.updates.view()).toEqual({
    ...{ mode: 'install', state: 'downloading', version: '1.5.0', pct: 0 },
  });
});

it('L29 §5.5: a body that never ends is cut at its limit, and one that never comes at 40 s', async () => {
  const at = await rig();
  const { url } = at.publish('1.5.0');
  let handed = 0;
  at.web.routes.set(url, () => ({
    status: 200,
    body: (async function* () {
      for (;;) {
        handed += 65_536;
        yield await Promise.resolve(Buffer.alloc(65_536, 'a'));
      }
    })(),
  }));
  await expect(at.updates.check()).rejects.toMatchObject({ code: 'update.verify_failed' });
  expect(handed).toBeLessThanOrEqual(FEED_MAX_BYTES + 65_536);

  at.web.routes.set(
    url,
    (signal) =>
      new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(new Error('aborted')));
      }),
  );
  const waiting = at.updates.check();
  await tick();
  at.clock.advance(40_000);
  await expect(waiting).rejects.toMatchObject({ code: 'update.network' });
});

it('L29 §5.5: follows only addresses with https, and not for ever', async () => {
  const at = await rig();
  const { url, text: feed } = at.publish('1.5.0');
  const storage = 'https://storage.example/feed';
  const to = (location: string) => () => ({ status: 302, location, body: once(Buffer.alloc(0)) });
  at.web.put(storage, feed);
  at.web.routes.set(url, to(storage));
  await at.updates.check();
  expect(code(at)).toBe('downloading');
  for (const target of ['http://storage.example/feed', 'file:///etc/passwd', url]) {
    const bad = await rig();
    bad.publish('1.5.0');
    bad.web.put('http://storage.example/feed', feed);
    bad.web.routes.set(url, to(target));
    await expect(bad.updates.check(), target).rejects.toMatchObject({ code: 'update.network' });
    expect(bad.web.asked.length).toBeLessThan(10);
    expect(bad.web.asked).not.toContain('http://storage.example/feed');
  }
});

it('L29 §5.5: says when the feed is older than 45 days, by a clock that can go back', async () => {
  const at = await rig();
  at.publish('1.4.0');
  at.clock.setWall((SEQ + 45 * 86_400) * 1_000 + 1);
  await at.updates.check();
  expect(at.updates.view()).toMatchObject({ state: 'up-to-date', stale: true });
  at.clock.setWall(1_000);
  await at.updates.check();
  expect(at.updates.view()).not.toHaveProperty('stale');
  // The clock says 1970. What was accepted still counts.
  at.publish('1.5.0', { seq: SEQ - 1 });
  await expect(at.updates.check()).rejects.toMatchObject({ code: 'update.verify_failed' });
});

it('L29 §5.5: a file of what was seen that cannot be read is put aside, and the build is the floor', async () => {
  const at = await rig();
  await at.memory.accepted('stable', SEQ + 50);
  await at.memory.setRolledBack('1.5.0');
  writeFileSync(join(at.dir, 'update-state.json'), '{"feedSeq":');
  mkdirSync(join(at.dir, 'backups'));
  writeFileSync(join(at.dir, 'backups/rolled-back-1.5.0-20261230T101112000Z.db'), '');
  const later = await rig({ dir: at.dir });
  expect(later.lines.join()).toContain('cannot be read');
  expect(readFileSync(join(at.dir, 'update-state.json.broken'), 'utf8')).toBe('{"feedSeq":');
  expect(later.memory.rolledBackFrom).toBe('1.5.0');
  later.publish('1.5.0', { seq: SEQ - 86_401 });
  await expect(later.updates.check()).rejects.toMatchObject({ code: 'update.verify_failed' });
});

it('L29 §5.5: asks after 30 s and then every six hours with a spread, and a build from source never', async () => {
  const at = await rig();
  at.updates.start();
  at.clock.advance(FIRST_CHECK_MS - 1);
  expect(at.web.asked).toHaveLength(0);
  at.clock.advance(1);
  await tick();
  expect(at.web.asked).toHaveLength(2);
  const wait = CHECK_EVERY_MS + CHECK_SPREAD_MS / 2;
  at.clock.advance(wait - 1);
  expect(at.web.asked).toHaveLength(2);
  at.clock.advance(1);
  await tick();
  expect(at.web.asked).toHaveLength(4);
  await at.updates.stop();
  at.clock.advance(10 * wait);
  await tick();
  expect(at.web.asked).toHaveLength(4);

  const source = await rig({ manifest: { updateMode: 'off' } });
  source.updates.start();
  source.clock.advance(10 * CHECK_EVERY_MS);
  await expect(source.updates.check()).rejects.toMatchObject({ code: 'update.off' });
  expect(source.updates.view()).toEqual({ state: 'off', reason: 'dev-build' });
  expect(source.web.asked).toEqual([]);
});

it('L29 §5.5: before the settings are known nothing is fetched but the feed', async () => {
  const at = await rig({ settings: null });
  at.publish('1.5.0');
  await at.updates.check();
  expect(at.updates.view()).toMatchObject({ state: 'available', sizeBytes: FILE.byteLength });
  expect(at.updates.installsOnQuit(false)).toBe(false);
  at.updates.configure({ auto: true, channel: 'stable' });
  await tick();
  expect(at.fake.log).toEqual(['download 1.5.0']);
});

it('L01 AC 8: what is ready goes in at a quit only without agents and with the setting', async () => {
  const at = await rig();
  at.publish('1.5.0');
  expect(at.updates.installsOnQuit(false)).toBe(false);
  await at.updates.check();
  expect(at.updates.installsOnQuit(false)).toBe(false);
  await tick();
  at.fake.finish();
  await tick();
  expect(at.updates.installsOnQuit(true)).toBe(false);
  expect(at.updates.installsOnQuit(false)).toBe(true);
  // A check that runs does not change that.
  at.web.routes.set(
    feedUrl(PAGE, 'stable', { platform: 'linux', arch: 'x64' }),
    () => new Promise(() => undefined),
  );
  void at.updates.check().catch(() => undefined);
  expect(at.updates.installsOnQuit(false)).toBe(true);
  expect(await at.updates.prepareInstall()).toBe(true);
  at.updates.launch(false);
  expect(at.fake.log.slice(1)).toEqual(['prepare 1.5.0', 'launch false']);
  at.updates.configure({ auto: false, channel: 'stable' });
  expect(at.updates.installsOnQuit(false)).toBe(false);
});

it('L29 §4.1: a quit during a download throws the part away and tells nobody', async () => {
  const at = await rig();
  at.publish('1.5.0');
  await at.updates.check();
  await tick();
  const before = at.told.length;
  await at.updates.stop();
  expect(at.fake.log).toEqual(['download 1.5.0', 'discard']);
  expect(at.told).toHaveLength(before);
});

it('L29 §6: an installation that fails is told, and the same version can be tried again', async () => {
  const at = await rig();
  at.publish('1.5.0');
  expect(() => at.updates.install(() => undefined)).toThrow('update.not_ready');
  await at.updates.check();
  await tick();
  at.fake.finish();
  await tick();
  at.fake.installer.prepare = () =>
    Promise.reject(Object.assign(new Error('x'), { code: 'EACCES' }));
  expect(await at.updates.prepareInstall()).toBe(false);
  expect(code(at)).toBe('update.install_failed');
  await at.updates.check();
  expect(code(at)).toBe('downloading');
});
