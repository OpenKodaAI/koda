import { describe, expect, it } from 'vitest';
import type { HostRecord } from '../record';
import { parseLines } from '../ssh-config/lines';
import { shownKey } from './connection';
import { commandHash, resolveTarget } from './target';
import { splitWindowsCommand } from './transport';
import { judgeKey, knownKinds } from './trust';

const ctx = { home: '/home/me', localUser: 'me', env: {} };
const row = (patch: Partial<HostRecord> = {}) => ({
  address: null,
  port: 22,
  username: null,
  alias: 'tide',
  jumpHostId: null,
  proxyCommandSha256: null,
  ...patch,
});
const target = (text: string, patch: Partial<HostRecord> = {}) =>
  resolveTarget(row(patch), parseLines(text), ctx);

describe('where a host is', () => {
  it('L24b AC 5: the row wins over the file, and the file fills what the row leaves open', () => {
    const file = 'Host tide\n HostName 10.0.0.4\n Port 2222\n User ada\n HostKeyAlias tide-key\n';
    expect(target(file)).toMatchObject({
      address: '10.0.0.4',
      port: 2222,
      username: 'ada',
      known: { name: '10.0.0.4', port: 2222, alias: 'tide-key' },
    });
    expect(target(file, { address: '10.0.0.9', port: 2200, username: 'bo' })).toMatchObject({
      address: '10.0.0.9',
      port: 2200,
      username: 'bo',
    });
    expect(resolveTarget(row({ alias: null, address: 'x.test' }), [], ctx)).toEqual({
      address: 'x.test',
      port: 22,
      username: 'me',
      known: { name: 'x.test', port: 22 },
    });
  });

  it('L24b §5.2: a jump host of the row wins over the ways of the file', () => {
    const file = 'Host tide\n HostName 10.0.0.4\n ProxyJump ada@gate:2200,inner\n';
    expect(target(file).hops).toMatchObject([
      { host: 'gate', port: 2200, user: 'ada' },
      { host: 'inner' },
    ]);
    expect(target(file, { jumpHostId: 'hst_gate' }).hops).toBeUndefined();
    const command = 'Host tide\n HostName 10.0.0.4\n ProxyCommand nc -X 5 %h %p\n';
    const sha256 = commandHash('nc -X 5 10.0.0.4 22');
    expect(target(command).proxy).toEqual({
      command: 'nc -X 5 10.0.0.4 22',
      sha256,
      confirmed: false,
    });
    expect(target(command, { proxyCommandSha256: sha256 }).proxy?.confirmed).toBe(true);
    // Another address is another command, so the old yes is not for it.
    expect(
      target(command, { proxyCommandSha256: sha256, address: '10.0.0.5' }).proxy?.confirmed,
    ).toBe(false);
  });
});

const key = (byte: number, type = 'ssh-ed25519') => {
  const name = Buffer.from(type);
  const blob = Buffer.concat([Buffer.from([0, 0, 0, name.length]), name, Buffer.alloc(32, byte)]);
  return { type, blob, revoked: false, line: byte, file: '/home/ada/.ssh/known_hosts' };
};
const stored = (one: ReturnType<typeof key>, confirmedAt: number | null = 1) => ({
  alg: one.type,
  sha256: shownKey(one.blob).sha256,
  confirmedAt,
});

describe('the key that a server shows', () => {
  const [a, b, rsa] = [key(1), key(2), key(3, 'ssh-rsa')];
  const judge = (
    row: ReturnType<typeof stored> | null,
    known: ReturnType<typeof key>[],
    shown = a,
  ) => judgeKey(row, known, shownKey(shown.blob));
  const koda = (one: ReturnType<typeof key>) => ({
    ...{ alg: one.type, sha256: shownKey(one.blob).sha256, from: 'koda' },
  });
  const inFile = (one: ReturnType<typeof key>) => ({
    ...{ ...koda(one), from: 'known_hosts', file: one.file, line: one.line },
  });

  it('L24b AC 2: a confirmed key is the only one that passes', () => {
    expect(judge(stored(a), [])).toEqual({ verdict: 'match', against: koda(a) });
    expect(judge(stored(b), [])).toEqual({ verdict: 'changed', against: koda(b) });
    // Also when the user's file has the new one: Koda's own record decides.
    expect(judge(stored(b), [a])).toEqual({ verdict: 'changed', against: koda(b) });
  });

  it('L24b §5.3: the file of the user confirms, contradicts or says nothing', () => {
    expect(judge(null, [])).toEqual({ verdict: 'unknown' });
    expect(judge(null, [a])).toEqual({ verdict: 'match', against: inFile(a), record: true });
    expect(judge(null, [rsa])).toEqual({ verdict: 'unknown' });
    // Imported: known, and trusted by nobody on this computer.
    const imported = { ...koda(a), from: 'import' };
    expect(judge(stored(a, null), [])).toEqual({ verdict: 'unknown', against: imported });
  });

  it('R5561: says which key speaks against this one, and where its line is', () => {
    expect(judge(null, [b])).toEqual({ verdict: 'changed', against: inFile(b) });
    // Trusted on another machine, and another key now.
    const imported = { ...koda(b), from: 'import' };
    expect(judge(stored(b, null), [])).toEqual({ verdict: 'unknown', against: imported });
    const revoked = { verdict: 'revoked', against: inFile(a) };
    expect(judge(null, [{ ...a, revoked: true }])).toEqual(revoked);
    // Also a key that a person confirmed, and also when another line trusts it.
    expect(judge(stored(a), [a, { ...a, revoked: true }])).toEqual(revoked);
  });

  it('L24b §5.3: the server is asked first for a key that is known', () => {
    expect(knownKinds(stored(rsa), [a])).toEqual(['ssh-rsa']);
    expect(knownKinds(null, [a, { ...rsa, revoked: true }])).toEqual(['ssh-ed25519']);
  });
});

it('L24b §5.2: a command of Windows is split as its programs do', () => {
  const split = splitWindowsCommand;
  expect(split('C:\\ssh\\nc.exe -x  p:1 %h')).toEqual(['C:\\ssh\\nc.exe', '-x', 'p:1', '%h']);
  expect(split('"C:\\Program Files\\nc.exe" "a b" ""')).toEqual([
    'C:\\Program Files\\nc.exe',
    'a b',
    '',
  ]);
  expect(split('x "say \\"hi\\"" "end\\\\" c\\d')).toEqual(['x', 'say "hi"', 'end\\', 'c\\d']);
});
