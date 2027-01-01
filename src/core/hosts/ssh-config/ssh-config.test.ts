import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, normalize } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { effectiveConfig, hasOpenSsh } from '../../../../test/fixtures/openssh-config';
import { aliasNames, parseHop, readConfig, resolveAlias, type ConfigItem } from '.';
import { matchesPattern, splitArguments } from './lines';

let home: string;
beforeEach(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), 'koda-sshcfg-')));
  await mkdir(join(home, '.ssh', 'conf.d'), { recursive: true });
});
afterEach(() => rm(home, { recursive: true, force: true }));

const file = (name = 'config') => join(home, '.ssh', name);
const ctx = () => ({ home, localUser: 'ana', env: { AGENT: '/run/agent.sock', EMPTY: '' } });
async function load(text: string, others: Record<string, string> = {}): Promise<ConfigItem[]> {
  for (const [name, body] of Object.entries(others)) await writeFile(file(name), body);
  await writeFile(file(), text);
  return readConfig(home);
}
const resolve = async (text: string, alias: string, others?: Record<string, string>) =>
  resolveAlias(await load(text, others), alias, ctx());

const LONG = `
# Work machines
Host build ci-?  !ci-9
  HostName=%h.corp.test
  User "build user"
  Port 2222
  IdentityFile ~/.ssh/build_ed25519
  IdentityFile %d/.ssh/second
  IdentitiesOnly yes

Host bastion
  HostName 192.0.2.1
  Port 2200

Host inner
  HostName 10.0.0.5
  ProxyJump deploy@bastion:2201,second
  ProxyCommand ignored %h
  HostKeyAlias inner-key
  UserKnownHostsFile "~/.ssh/known work" /etc/none

Host cloud
  ProxyCommand sh -c "tunnel --host %h --port %p --user %r # 100%%"
  ProxyJump bastion
  IdentityAgent $AGENT
  ServerAliveInterval 7

Host ci-9
Include conf.d/only.conf
Host *
Include conf.d/?.conf
  User fallback
  Port 22
  ServerAliveInterval 30
`;
const EXTRA = {
  'conf.d/a.conf': 'User from-a\nHost extra\n  HostName extra.test\n',
  'conf.d/b.conf': 'Host build\n  Port 9\n',
  'conf.d/only.conf': 'Port 77\n',
};

describe('the reader of the OpenSSH client file (L24b §5.2)', () => {
  it('takes the first value, patterns, quotes, tokens and included files', async () => {
    const items = await load(LONG, EXTRA);
    expect(aliasNames(items)).toEqual(['build', 'bastion', 'inner', 'cloud', 'ci-9', 'extra']);
    expect(resolveAlias(items, 'build', ctx())).toMatchObject({
      hostName: 'build.corp.test',
      user: 'build user',
      port: 2222,
      identityFiles: [join(home, '.ssh/build_ed25519'), join(home, '.ssh/second')],
      identitiesOnly: true,
      serverAliveSeconds: 30,
      unsupported: [],
    });
    expect(resolveAlias(items, 'ci-9', ctx())).toMatchObject({
      hostName: 'ci-9',
      user: 'from-a',
      port: 77,
    });
    expect(resolveAlias(items, 'other', ctx()).port).toBe(22);
    const inner = resolveAlias(items, 'inner', ctx());
    expect(inner).toMatchObject({
      proxyJump: ['deploy@bastion:2201', 'second'],
      hostKeyAlias: 'inner-key',
      knownHostsFiles: [join(home, '.ssh/known work'), normalize('/etc/none')],
    });
    expect(inner.proxyCommand).toBeUndefined();
    expect(resolveAlias(items, 'cloud', ctx())).toMatchObject({
      proxyCommand: 'sh -c "tunnel --host cloud --port 22 --user from-a # 100%"',
      identityAgent: '/run/agent.sock',
      serverAliveSeconds: 7,
    });
    expect(resolveAlias(items, 'extra', ctx())).toMatchObject({ hostName: 'extra.test' });
  });

  it.runIf(hasOpenSsh && process.platform !== 'win32')(
    'agrees with ssh -G about the same files',
    async () => {
      const text = LONG.replaceAll('conf.d/', join(home, '.ssh', 'conf.d', '/')).replace(
        '$AGENT',
        '/run/agent.sock',
      );
      const items = await load(text, EXTRA);
      for (const alias of [
        'build',
        'bastion',
        'inner',
        'cloud',
        'extra',
        'ci-4',
        'ci-9',
        'other',
      ]) {
        const theirs = effectiveConfig(file(), alias);
        const ours = resolveAlias(items, alias, ctx());
        const one = (key: string) => theirs.get(key)?.[0];
        expect(ours.hostName, alias).toBe(one('hostname'));
        expect(ours.user, alias).toBe(one('user'));
        expect(ours.port ?? 22, alias).toBe(Number(one('port')));
        expect(ours.serverAliveSeconds ?? 0, alias).toBe(Number(one('serveraliveinterval')));
        expect(ours.identitiesOnly, alias).toBe(one('identitiesonly') === 'yes');
        expect(ours.hostKeyAlias, alias).toBe(one('hostkeyalias'));
        expect(ours.proxyJump?.join(','), alias).toBe(one('proxyjump'));
        // `ssh -G` prints the command before the tokens are filled in.
        expect(ours.proxyCommand !== undefined, alias).toBe(one('proxycommand') !== undefined);
        expect(ours.identityAgent, alias).toBe(one('identityagent'));
        if (alias === 'build')
          expect(theirs.get('identityfile')).toEqual(['~/.ssh/build_ed25519', '%d/.ssh/second']);
      }
    },
  );

  it('names what it cannot follow, and says when no way is left', async () => {
    const text = `
Host plain
  StrictHostKeyChecking no
  CertificateFile ~/.ssh/id-cert.pub
  PKCS11Provider /usr/lib/token.so
  GSSAPIAuthentication yes
  PermitLocalCommand yes
  LocalCommand touch /tmp/ran
  CertificateFile none
Host token
  ProxyCommand connect %n:%p
Host off
  ProxyCommand none
  ProxyJump bastion
  GSSAPIAuthentication no
  StrictHostKeyChecking ask
`;
    expect((await resolve(text, 'plain')).unsupported).toEqual([
      'CertificateFile',
      'GSSAPIAuthentication',
      'PKCS11Provider',
      'PermitLocalCommand',
      'StrictHostKeyChecking',
    ]);
    const token = await resolve(text, 'token');
    expect(token).toMatchObject({ unsupported: ['ProxyCommand'], routeNeeds: 'ProxyCommand' });
    expect(token.proxyCommand).toBeUndefined();
    const off = await resolve(text, 'off');
    expect(off.unsupported).toEqual([]);
    // `none` stands first, so it also ends the search for another way.
    expect([off.proxyCommand, off.proxyJump]).toEqual([undefined, undefined]);
  });

  it('never applies a Match block, and names it', async () => {
    const text = `
Match exec "touch ${join('/tmp', 'koda-never')}"
  ProxyCommand evil
Match host vpn.test
  ProxyJump gate
Match all
  User everyone
Host known
  HostName known.test
`;
    expect(await resolve(text, 'known')).toMatchObject({
      user: 'everyone',
      unsupported: ['Match'],
      hostName: 'known.test',
    });
    const bare = await resolve(text, 'vpn.test');
    expect(bare).toMatchObject({ unsupported: ['Match'], routeNeeds: 'Match' });
    expect(bare.proxyCommand).toBeUndefined();
  });

  it('gives the row of the host the last word, also in the tokens of a command', async () => {
    const items = await load('Host a\n  HostName one.test\n  Port 7\n  ProxyCommand t %h %p %r\n');
    const fixed = { address: 'two.test', user: 'root', port: 8 };
    expect(resolveAlias(items, 'a', ctx(), fixed)).toMatchObject({
      hostName: 'two.test',
      port: 8,
      user: 'root',
      proxyCommand: 't two.test 8 root',
    });
  });

  it('does not ask another agent when the named one cannot be found', async () => {
    const text =
      'Host a\n  IdentityAgent $NOBODY\nHost b\n  IdentityAgent none\nHost c\n  IdentityAgent SSH_AUTH_SOCK\n';
    expect(await resolve(text, 'a')).toMatchObject({
      identityAgent: 'none',
      unsupported: ['IdentityAgent'],
    });
    expect((await resolve(text, 'b')).identityAgent).toBe('none');
    expect((await resolve(text, 'c')).identityAgent).toBeUndefined();
  });

  it.each(['\\\\.\\pipe\\agent.1', '"\\\\\\\\.\\\\pipe\\\\agent.1"'])(
    'R5244: a named pipe is meant with one backslash or with two: %s',
    async (written) => {
      const { identityAgent } = await resolve(`Host a\n  IdentityAgent ${written}\n`, 'a');
      expect(identityAgent).toBe('\\\\.\\pipe\\agent.1');
    },
  );

  it('ends an Include that goes in circles, too deep, too wide or to another computer', async () => {
    await writeFile(file(), 'Include config\n');
    await expect(readConfig(home)).rejects.toMatchObject({ code: 'host.ssh_config_unreadable' });
    await writeFile(file(), 'Include \\\\\\\\share\\folder\\config\n');
    await expect(readConfig(home)).rejects.toMatchObject({ code: 'host.ssh_config_unreadable' });
    await writeFile(file(), 'Include missing\nInclude nothing/*\nHost a\n');
    expect(aliasNames(await readConfig(home))).toEqual(['a']);
    await writeFile(file(), 'x'.repeat(1024 * 1024 + 1));
    await expect(readConfig(home)).rejects.toMatchObject({ code: 'host.ssh_config_unreadable' });
    await rm(file());
    expect(await readConfig(home)).toEqual([]);
    await mkdir(file());
    await expect(readConfig(home)).rejects.toMatchObject({ code: 'host.ssh_config_unreadable' });
  });

  it('reads patterns and quotes in linear time', () => {
    expect(matchesPattern('a'.repeat(4_000), `${'*a'.repeat(400)}b`)).toBe(false);
    expect(matchesPattern('web-12.test', 'web-??.*')).toBe(true);
    expect(matchesPattern('web', 'web?')).toBe(false);
    expect(splitArguments('one "two three" fo"u"r # five')).toEqual(['one', 'two three', 'four']);
    expect(splitArguments('"open')).toBeUndefined();
  });

  it('reads the hops of a jump and refuses anything else', () => {
    expect(parseHop('me@gate.test:2200')).toEqual({ host: 'gate.test', user: 'me', port: 2200 });
    expect(parseHop('ssh://me@[2001:db8::1]:22/')).toEqual({
      host: '2001:db8::1',
      user: 'me',
      port: 22,
    });
    expect(parseHop('gate')).toEqual({ host: 'gate' });
    for (const bad of ['', '-oProxyCommand=x', 'a b', 'gate:0', 'gate:99999', '-x@gate', 'a:b:c'])
      expect(parseHop(bad), bad).toBeUndefined();
  });
});
