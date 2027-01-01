import { createHmac } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { it } from 'vitest';
import { CONFIG_LIMITS, lookupKnownHosts, readConfig } from '../../src/core/hosts/ssh-config';
import { matchesPattern, parseLines, splitArguments } from '../../src/core/hosts/ssh-config/lines';
import { aliasNames, parseHop, resolveAlias } from '../../src/core/hosts/ssh-config/resolve';
import { answerLater, expect, fc, holds, textWith, wordWithout } from './support';

/** `ssh_config` and `known_hosts` (L24b §5.3, L28 §5.10). */

const SIGNS = ['"', "'", '\\', '#', '=', ' ', '\t', '%', '~', '$', '{', '}', '*', '?', '!', ','];
const KEYWORDS = [
  ...['Host', 'Match', 'HostName', 'User', 'Port', 'IdentityFile', 'IdentityAgent', 'ProxyJump'],
  ...['ProxyCommand', 'UserKnownHostsFile', 'ServerAliveInterval', 'HostKeyAlias', 'Ciphers'],
];
const quoted = (text: string) => `"${text.replace(/["\\]/g, '\\$&')}"`;

it('ssh_config: a quoted argument comes back as it was', async () => {
  await holds(
    fc.property(fc.array(textWith(SIGNS, 8), { maxLength: 6 }), (args) => {
      expect(splitArguments(args.map(quoted).join(' '))).toEqual(args);
    }),
  );
});

it('ssh_config: any text gives lines with a keyword in lower case, and never an error', async () => {
  const line = fc
    .tuple(
      fc.constantFrom(...KEYWORDS, ''),
      fc.constantFrom(' ', '=', '\t'),
      fc.oneof(textWith(SIGNS, 10), fc.constantFrom('0', '22', '65536', '-1')),
    )
    .map((parts) => parts.join(''));
  const context = { home: '/home/ada', localUser: 'ada', env: { NAME: 'value%h' } };
  await holds(
    fc.property(fc.array(line, { maxLength: 20 }), (lines) => {
      const items = parseLines(`Host one\n${lines.join('\n')}`);
      for (const { key } of items) expect(key).toMatch(/^[a-z][a-z0-9]*$/);
      expect(aliasNames(items, 3).length).toBeLessThanOrEqual(3);
      const { port, identityFiles, knownHostsFiles = [] } = resolveAlias(items, 'one', context);
      if (port !== undefined) expect(port > 0 && port < 65_536).toBe(true);
      for (const file of [...identityFiles, ...knownHostsFiles])
        expect(isAbsolute(file) || file.startsWith('\\\\.\\pipe\\'), file).toBe(true);
    }),
  );
});

it('ssh_config: a pattern means what the regular expression for it means', async () => {
  const text = fc
    .array(fc.constantFrom('a', 'b', '*', '?', '.', '\n'), { maxLength: 8 })
    .map((signs) => signs.join(''));
  await holds(
    fc.property(text, text, (value, pattern) => {
      const same = pattern.replace(/[.]/g, '\\.').replaceAll('*', '[^]*').replaceAll('?', '[^]');
      expect(matchesPattern(value, pattern)).toBe(new RegExp(`^${same}$`).test(value));
    }),
  );
});

it('ssh_config: a hop of ProxyJump comes back, and an option is never a host', async () => {
  const name = fc.stringMatching(/^[A-Za-z0-9._][A-Za-z0-9._-]{0,20}$/);
  await holds(
    fc.property(
      name,
      fc.option(name, { nil: undefined }),
      fc.option(fc.integer({ min: 1, max: 65_535 }), { nil: undefined }),
      (host, user, port) => {
        const text = `${user === undefined ? '' : `${user}@`}${host}${port === undefined ? '' : `:${port}`}`;
        expect(parseHop(text)).toEqual({
          host,
          ...(user === undefined ? {} : { user }),
          ...(port === undefined ? {} : { port }),
        });
      },
    ),
  );
  await holds(
    fc.property(textWith(['-', '@', ':', '[', ']', '/', 'ssh://', ' ', 'o', '1'], 10), (text) => {
      const hop = parseHop(text);
      expect(hop?.host.startsWith('-') ?? false).toBe(false);
      expect(hop?.user?.startsWith('-') ?? false).toBe(false);
      expect(/\s/.test(hop?.host ?? '')).toBe(false);
    }),
  );
});

it('ssh_config: a file over the limit is refused and not read in part', async () => {
  const home = await mkdtemp(join(tmpdir(), 'koda-config-'));
  try {
    await mkdir(join(home, '.ssh'));
    const file = join(home, '.ssh', 'config');
    await writeFile(file, 'Host a\n'.padEnd(CONFIG_LIMITS.bytes, '#'));
    expect(await answerLater(() => readConfig(home))).toHaveProperty('value');
    await writeFile(file, 'Host a\n'.padEnd(CONFIG_LIMITS.bytes + 1, '#'));
    expect(await answerLater(() => readConfig(home))).toEqual({
      code: 'host.ssh_config_unreadable',
    });
    await writeFile(file, 'Include config\n');
    expect(await answerLater(() => readConfig(home))).toEqual({
      code: 'host.ssh_config_unreadable',
    });
  } finally {
    await rm(home, { recursive: true });
  }
});

const hashed = (name: string, salt: Uint8Array) =>
  `|1|${Buffer.from(salt).toString('base64')}|${createHmac('sha1', salt).update(name).digest('base64')}`;

it('known_hosts: finds exactly the lines of the host, plain or hashed, and says which are revoked', async () => {
  const entry = fc.record({
    mine: fc.boolean(),
    revoked: fc.boolean(),
    hash: fc.option(fc.uint8Array({ minLength: 20, maxLength: 20 }), { nil: undefined }),
    blob: fc.uint8Array({ minLength: 1, maxLength: 40 }),
    noise: fc.option(wordWithout(/[\r\n]|^\s*[@\w|[]/, ['#', ' ', '!', ',']), { nil: undefined }),
  });
  await holds(
    fc.property(fc.array(entry, { maxLength: 12 }), fc.constantFrom(22, 2_222), (entries, port) => {
      const mine = port === 22 ? 'host.example' : `[host.example]:${port}`;
      const lines = entries.flatMap(({ mine: own, revoked, hash, blob, noise }) => {
        const name = own ? mine : 'other.example';
        const shown = hash ? hashed(name, hash) : name;
        const key = `${revoked ? '@revoked ' : ''}${shown} ssh-ed25519 ${Buffer.from(blob).toString('base64')}`;
        return noise === undefined ? [key] : [noise, key];
      });
      const found = lookupKnownHosts(lines.join('\n'), { name: 'Host.Example', port });
      expect(found.map(({ blob, revoked }) => ({ blob: [...blob], revoked }))).toEqual(
        entries
          .filter((one) => one.mine)
          .map(({ blob, revoked }) => ({ blob: [...blob], revoked })),
      );
      for (const { line } of found) expect(lines[line - 1]).toContain('ssh-ed25519');
    }),
  );
});

it('known_hosts: any text gives keys or none, and never an error', async () => {
  const signs = [
    ...SIGNS,
    '\n',
    '|1|',
    '|',
    '@revoked ',
    'a',
    'ssh-rsa AAAA',
    'ssh-rsa =',
    '[a]:22 ',
  ];
  await holds(
    fc.property(textWith(signs), (text) => {
      for (const { blob, line } of lookupKnownHosts(text, { name: 'a', port: 22 })) {
        expect(blob.length).toBeGreaterThan(0);
        expect(line).toBeLessThanOrEqual(text.split('\n').length);
      }
    }),
  );
});
