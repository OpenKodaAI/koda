import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { onTestFinished } from 'vitest';
import { tempDir } from '../../src/core/kernel/testing';

const root = resolve(import.meta.dirname, '../..');

/**
 * A `koda-desk` without a screen, for tests of everything around it. It speaks the protocol of
 * `helpers/desk`, notes what it was asked in `~/desk.log`, and somebody presses the Stop of its
 * sign when `~/desk.stop` appears. The real program is tested in `test/helpers/koda-desk.test.ts`.
 */
const PROGRAM = `#!${process.execPath}
if (process.argv[2] === 'selftest') process.exit(0);
const fs = require('node:fs');
const home = process.env.HOME;
const note = (what) => fs.appendFileSync(home + '/desk.log', JSON.stringify(what) + '\\n');
const say = (what) => process.stdout.write(JSON.stringify(what) + '\\n');
const [W, H] = [320, 200];
function picture() {
  const head = Buffer.from('qoif\\0\\0\\0\\0\\0\\0\\0\\0\\x03\\0', 'latin1');
  head.writeUInt32BE(W, 4);
  head.writeUInt32BE(H, 8);
  const parts = [head, Buffer.from([0xfe, 40, 90, 200])];
  for (let left = W * H - 1; left > 0; left -= 62)
    parts.push(Buffer.from([0xc0 | (Math.min(left, 62) - 1)]));
  return Buffer.concat([...parts, Buffer.from([0, 0, 0, 0, 0, 0, 0, 1])]);
}
let cursor = { x: 10, y: 10 };
let at = null;
note({ op: 'started', args: process.argv.slice(2), display: process.env.DISPLAY,
  authority: process.env.XAUTHORITY, others: Object.keys(process.env).filter((name) => /KODA|SSH/.test(name)) });
setInterval(() => {
  if (!fs.existsSync(home + '/desk.stop')) return;
  fs.rmSync(home + '/desk.stop');
  note({ op: 'stopped' });
  say({ event: 'stopped' });
}, 20);
const answers = {
  open: () => ({}),
  displays: () => [{ name: 'DP-1', primary: true, x: 0, y: 0, width: W, height: H }],
  cursor: () => cursor,
  selfTest: () => true,
  activity: () => ({ cursor, injectedAgoMs: at && Date.now() - at, personAgoMs: null }),
};
let rest = '';
process.stdin.on('data', (data) => {
  const lines = (rest + data).split('\\n');
  rest = lines.pop();
  for (const line of lines) {
    const { id, ...asked } = JSON.parse(line);
    if (asked.op !== 'activity') note(asked);
    if (asked.op === 'capture') {
      const file = picture();
      say({ id, ok: true, value: { bytes: file.length } });
      process.stdout.write(file);
      continue;
    }
    if (asked.at || asked.to) [cursor, at] = [asked.to || asked.at, Date.now()];
    say({ id, ok: true, value: answers[asked.op] ? answers[asked.op]() : null });
  }
});
const end = () => { note({ op: 'ended' }); process.exit(0); };
process.stdin.on('end', end);
// Whoever asked can be gone before the answer to its last question.
process.stdout.on('error', end);
process.on('SIGTERM', end);
say({ event: 'ready', protocol: 1 });
`;

export interface DeskNote {
  op: string;
  [name: string]: unknown;
}
/** What the program on the host was asked. */
export const deskLog = (home: string): DeskNote[] =>
  existsSync(join(home, 'desk.log'))
    ? readFileSync(join(home, 'desk.log'), 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as DeskNote)
    : [];

const pin = (data: string) => ({
  size: Buffer.byteLength(data),
  sha256: createHash('sha256').update(data).digest('hex'),
});

/** Adds a `koda-desk` for this kind of host to the resources of an app. */
export function addDesk(resources: string): void {
  const target = `linux-${process.arch}`;
  const files = { 'koda-hook': '#!/bin/sh\nexit 1\n', 'koda-desk': PROGRAM };
  const folder = join(resources, 'host-helpers', target);
  mkdirSync(folder, { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(join(folder, name), text);
  const hostHelpers = {
    [target]: { kodaHook: pin(files['koda-hook']), kodaDesk: pin(files['koda-desk']) },
  };
  const manifest = join(resources, 'build-manifest.json');
  const known = existsSync(manifest) ? (JSON.parse(readFileSync(manifest, 'utf8')) as object) : {};
  writeFileSync(manifest, JSON.stringify({ ...known, hostHelpers }));
}

/** The resources of an app that has a `koda-desk`, for a host without a Core. */
export function resourcesWithDesk(): string {
  const { path, cleanup } = tempDir('koda-resources-');
  onTestFinished(cleanup);
  for (const name of readdirSync(join(root, 'resources')))
    if (name !== 'build-manifest.json')
      symlinkSync(join(root, 'resources', name), join(path, name));
  addDesk(path);
  return path;
}

/** `who` of a host: its user is at the screen. */
export const AT_THE_SCREEN = '#!/bin/sh\necho "$(id -un) :0 2026-01-01 08:00 (:0)"\n';
