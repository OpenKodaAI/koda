import {
  appendFileSync,
  linkSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, afterEach, expect, it } from 'vitest';
import { encoded, journal, put, seedLocalStorage, storageKey } from './fixture.test-support';
import { readLegacySnapshot } from './reader';

const prefs = 'koda.preferences';
const config = 'koda.settings';
const dark = put(prefs, 'dark');
const light = put(prefs, 'light');
const dev = 'http://localhost:5281';
let profile: string;
beforeEach(() => {
  profile = mkdtempSync(join(tmpdir(), 'koda-ui-'));
});
afterEach(() => rmSync(profile, { recursive: true, force: true }));
const read = () => readLegacySnapshot(profile);

it('reads only the two selected keys across compressed tables and UTF-16 fragments without modifying files', () => {
  const text = 'á📁'.repeat(21_000);
  const { dir, files } = seedLocalStorage(
    profile,
    [put(prefs, text), put('unrelated', 'ignore me'), put(config, 'bad', 'https://localhost:1234')],
    [dark, [storageKey(config), encoded('olá')]],
  );
  expect(read()).toEqual({ origin: 'file://', preferences: text, settings: 'olá' });
  expect(readdirSync(dir).sort()).toEqual(Object.keys(files).sort());
  for (const [name, data] of Object.entries(files))
    expect(readFileSync(join(dir, name)).equals(data)).toBe(true);
});

it('selects the most recent single eligible origin, reading a UTF-16 key', () => {
  const key = Buffer.concat([Buffer.from('_' + dev + '\0'), encoded(prefs, true)]);
  seedLocalStorage(profile, [
    light,
    put(config, 'file only'),
    [key, encoded('compact')],
    put(prefs, 'no', 'http://localhost:5000.other'),
    put(prefs, 'no', 'http://localhost:65536'),
    put(config, 'no', 'app://koda'),
  ]);
  expect(read()).toEqual({ origin: dev, preferences: 'compact' });
});

it('uses only live tables and logs and respects the highest sequence and tombstones', () => {
  const { dir } = seedLocalStorage(profile, [[storageKey(prefs)], put(config, 'ok')], [dark]);
  writeFileSync(join(dir, '000001.log'), journal(99, [light]));
  writeFileSync(join(dir, '000001.ldb'), Buffer.of(0));
  expect(read()).toEqual({ origin: 'file://', settings: 'ok' });
  writeFileSync(join(dir, '000004.log'), journal(5, [[Buffer.from('META:file://')]]));
  expect(read()).toBeNull();
});

it.each(['CURRENT', 'MANIFEST-000001', '000002.ldb', '000003.log'])(
  'refuses a truncated %s even with another value available',
  (name) => {
    const { dir, files } = seedLocalStorage(profile, [light], [dark]);
    truncateSync(join(dir, name), files[name]!.length - 1);
    expect(read()).toBeNull();
  },
);
it.each(['MANIFEST-000001', '000002.ldb', '000003.log'])(
  'checks the CRC of %s before returning anything',
  (name) => {
    const { dir, files } = seedLocalStorage(profile, [light], [dark]);
    const data = files[name]!;
    data[8] = data[8]! ^ 1;
    writeFileSync(join(dir, name), data);
    expect(read()).toBeNull();
  },
);

it('rejects corrupt or unknown newest values and unsupported schemas', () => {
  const { dir } = seedLocalStorage(profile, [light], [dark]);
  const path = join(dir, '000003.log');
  appendFileSync(path, journal(42, [[storageKey(prefs), Buffer.of(0, 42)]]));
  expect(read()).toBeNull();
  appendFileSync(path, journal(43, [[storageKey(prefs), Buffer.of(2, 1)]]));
  expect(read()).toBeNull();
  appendFileSync(path, journal(44, [dark, [Buffer.from('VERSION'), Buffer.of(50)]]));
  expect(read()).toBeNull();
});

it('skips an absent profile, an oversized value and a linked journal', () => {
  expect(read()).toBeNull();
  const { dir } = seedLocalStorage(profile, [put(prefs, 'x'.repeat(1_048_577))]);
  expect(read()).toBeNull();
  const path = join(dir, '000003.log');
  writeFileSync(path, journal(1, [[Buffer.from('VERSION'), Buffer.of(49)], dark]));
  expect(read()?.preferences).toBe('dark');
  linkSync(path, join(profile, 'other'));
  expect(read()).toBeNull();
});

it('refuses a linked parent directory', () => {
  const { dir } = seedLocalStorage(profile, [light]);
  const target = join(profile, 'outside');
  renameSync(dir, target);
  symlinkSync(target, dir, 'junction');
  expect(read()).toBeNull();
});

it.each([prefs, config])('preserves an origin clear after a later write to %s', (key) => {
  const meta = Buffer.from('META:file://');
  const { dir } = seedLocalStorage(
    profile,
    [[meta], [meta, encoded('recreated')], put(key, 'new')],
    [light, put(config, 'old')],
  );
  expect(read()).toEqual({
    origin: 'file://',
    [key === prefs ? 'preferences' : 'settings']: 'new',
  });
  appendFileSync(join(dir, '000003.log'), journal(90, [[meta], [meta, encoded('again')]]));
  expect(read()).toBeNull();
});
