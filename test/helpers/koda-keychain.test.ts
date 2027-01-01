import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { afterEach, describe, expect, it } from 'vitest';
import type { KeychainAddon } from '../../src/main/bridge/keychain';
import { program } from './program';

/**
 * `koda-keychain` in the real Keychain of the person who runs it (L03 §5.14). Every item has an
 * instance of its own and is gone afterwards. The program that macOS knows here is Node.
 */
const load = createRequire(import.meta.url);

describe.skipIf(process.platform !== 'darwin')('koda-keychain', () => {
  const addon = () => load(program('koda-keychain.node')) as KeychainAddon;
  const made: string[] = [];
  const instance = () => {
    const id = `test-${randomUUID()}`;
    made.push(id);
    return id;
  };
  const service = (id: string) => `dev.koda.guardrail-anchor.${id}`;
  const security = (...args: string[]) =>
    execFileSync('/usr/bin/security', args, { encoding: 'utf8', stdio: 'pipe', timeout: 20_000 });
  afterEach(() => {
    for (const id of made.splice(0)) addon().remove(id);
  });

  it('L03 AC 36 [macos-ci]: writes, changes, reads and removes the anchor of one instance', () => {
    const [id, other] = [instance(), instance()];
    const { read, write, remove } = addon();
    expect(read(id)).toBeNull();
    write(id, '{"v":1,"epoch":1}');
    expect(read(id)).toBe('{"v":1,"epoch":1}');
    const long = 'x'.repeat(4_096);
    write(id, long);
    expect(read(id)).toBe(long);
    expect(read(other)).toBeNull();
    remove(id);
    remove(id);
    expect(read(id)).toBeNull();
  });

  it('L03 AC 36 [macos-ci]: an item that every program may read is never read, and a write replaces it', () => {
    const id = instance();
    // `-A` opens the item to everybody, so macOS would give it to Koda without a question.
    security('add-generic-password', '-A', '-a', 'Koda', '-s', service(id), '-w', 'forged');
    expect(() => addon().read(id)).toThrow(expect.objectContaining({ code: 'foreign' }));
    addon().write(id, 'mine');
    expect(addon().read(id)).toBe('mine');
  });

  it('L03 AC 29 [macos-ci]: an item of another program fails at once, without a question for the person', () => {
    const id = instance();
    security('add-generic-password', '-a', 'Koda', '-s', service(id), '-w', 'forged');
    expect(() => addon().read(id)).toThrow(
      expect.objectContaining({ code: expect.stringMatching(/^-\d+$/) as string }),
    );
    addon().write(id, 'mine');
    expect(addon().read(id)).toBe('mine');
  });

  it('takes no other name and no value that is empty or too long', () => {
    const { read, write } = addon();
    for (const id of ['', 'a/b', 'a.b', 'a'.repeat(65)])
      expect(() => read(id)).toThrow(expect.objectContaining({ code: 'argument' }));
    for (const value of ['', 'x'.repeat(4_097)])
      expect(() => write(instance(), value)).toThrow(expect.objectContaining({ code: 'argument' }));
  });
});
