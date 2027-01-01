import {
  constants,
  mkdtempSync,
  openSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { plainText } from './runner-plain-file';

/** As on Windows, where Node has neither `O_NOFOLLOW` nor `O_NONBLOCK`. */
const flags = constants.O_RDONLY;

function folder() {
  const root = mkdtempSync(join(tmpdir(), 'koda-plain-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const file = (name: string) => join(root, name);
  writeFileSync(file('secret'), 'A key.');
  writeFileSync(file('AGENTS.md'), 'Use tabs.');
  return file;
}

it('R4740: a plain file is read up to the limit', () => {
  const file = folder();
  expect(plainText(file('AGENTS.md'), 100, { flags })).toBe('Use tabs.');
  expect(plainText(file('AGENTS.md'), 3, { flags })).toBe('Use');
  expect(plainText(file('none'), 100, { flags })).toBeUndefined();
});

it('R4740: a link is refused without the flag that refuses it', () => {
  const file = folder();
  symlinkSync(file('secret'), file('CLAUDE.md'));
  expect(plainText(file('CLAUDE.md'), 100, { flags })).toBeUndefined();
});

it('R4740: a link that takes the place of the file before it is opened is refused', () => {
  const file = folder();
  const open: typeof openSync = (path, mode) => {
    renameSync(file('AGENTS.md'), file('old'));
    symlinkSync(file('secret'), file('AGENTS.md'));
    return openSync(path, mode);
  };
  expect(plainText(file('AGENTS.md'), 100, { flags, open })).toBeUndefined();
});
