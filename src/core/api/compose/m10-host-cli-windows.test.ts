import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { makeSshKey, startFakeSsh, type FakeSsh } from '../../../../test/fake-ssh';
import { runner } from '../../../../test/fake-windows';
import { canBuild, windowsProgram, type Called } from '../../../../test/fake-windows/relay';
import { resourcesWithHelpers } from '../../../../test/fixtures/host-helpers';
import { HOST_CLI, visit } from '../../../../test/fixtures/m10-host-cli';
import {
  hasPowerShell,
  hasWine,
  ownName,
  windowsName,
  windowsSystem,
} from '../../hosts/posix/testing';
import { withHostAgent } from './m10-host-agent-fixture';
import {
  answer,
  answers,
  cliAgent,
  cliLog,
  during,
  hook,
  notices,
  runs,
  started,
  steps,
  turn,
} from './m10-host-cli-fixture';

/**
 * Turns of an agent CLI on a Windows host (L24b §5.31): with the helpers of Koda in wine, and in
 * PowerShell 7 without any of them. The CLI itself is a program of this computer, which gets each
 * path as this computer knows it.
 */

const sshKey = makeSshKey();
const own = (text: string) => (/^[Zz]:/.test(text) ? ownName(text) : text);

describe.each([
  { tier: 'winsup', there: hasWine && canBuild },
  { tier: 'powershell', there: hasPowerShell },
] as const)('Claude Code on a Windows host with $tier', ({ tier, there }) => {
  let system: Awaited<ReturnType<typeof windowsSystem>>;
  let fake: FakeSsh;
  let relay: { close(): void } | undefined;
  beforeAll(async () => {
    if (!there) return;
    system = await windowsSystem(tier);
    const { home, env, serve } = system;
    const bin = join(home, '..', 'bin');
    writeFileSync(join(home, 'cli.mjs'), HOST_CLI);
    const start = ({ args, cwd, configDir }: Called) => ({
      file: process.execPath,
      args: [join(home, 'cli.mjs'), 'claude', ...args.map(own)],
      cwd: own(cwd),
      env: {
        ...{ HOME: home, FAKE_CLI_HOME: home, PATH: `${bin}:/usr/bin:/bin` },
        ...(configDir ? { CLAUDE_CONFIG_DIR: own(configDir) } : {}),
      },
    });
    if (tier === 'winsup') relay = await windowsProgram(bin, 'claude', start);
    else
      writeFileSync(
        join(bin, 'claude.exe'),
        `#!/bin/sh
export HOME='${home}' FAKE_CLI_HOME='${home}'
case $CLAUDE_CONFIG_DIR in Z:*)
  CLAUDE_CONFIG_DIR=$(printf '%s' "\${CLAUDE_CONFIG_DIR#Z:}" | tr '\\\\' /); export CLAUDE_CONFIG_DIR ;;
esac
for a; do
  shift
  case $a in Z:*) a=$(printf '%s' "\${a#Z:}" | tr '\\\\' /) ;; esac
  set -- "$@" "$a"
done
exec '${process.execPath}' '${home}/cli.mjs' claude "$@"
`,
        { mode: 0o755 },
      );
    // The PowerShell of this computer starts no program by the name that Windows has for it.
    writeFileSync(
      join(bin, 'powershell.mjs'),
      `import { spawnSync } from 'node:child_process';
const args = process.argv.slice(2);
const at = args.indexOf('-EncodedCommand') + 1;
const text = Buffer.from(args[at], 'base64').toString('utf16le');
if (text.includes('CLAUDE_CONFIG_DIR')) {
  const own = text.replace(/^& 'Z:([^']*)'/m, (_, path) => "& '" + path.replaceAll('\\\\', '/') + "'");
  args[at] = Buffer.from(own, 'utf16le').toString('base64');
}
process.exit(spawnSync('pwsh', args, { stdio: 'inherit' }).status ?? 1);
`,
    );
    writeFileSync(
      join(bin, 'powershell.exe'),
      `#!/bin/sh\nexec '${process.execPath}' '${bin}/powershell.mjs' "$@"\n`,
      { mode: 0o755 },
    );
    fake = await startFakeSsh({
      ...{ users: { ada: { keys: [sshKey.publicKey] } }, home, env },
      ident: 'OpenSSH_for_Windows_9.5',
      // As the server of Windows: a port and no socket.
      forwarding: { streamLocal: false },
      handlers: [serve],
    });
  });
  afterAll(async () => {
    relay?.close();
    await fake?.close();
    await system?.close();
  });
  const agentWithHost = withHostAgent(
    () => startFakeProviderServer([...defaultRoutes]),
    () => ({
      key: sshKey,
      server: {
        ...{ host: fake.host, port: fake.port, hostKey: fake.hostKey, link: fake.link },
        ...{ home: windowsName(system.home), here: system.home },
      },
    }),
    (home) => ({ discovery: 'path', env: { HOME: home, PATH: home } }),
  );
  const signedIn = () => {
    mkdirSync(join(system.home, '.claude'), { recursive: true });
    writeFileSync(join(system.home, '.claude', 'signed-in'), '');
  };

  it.runIf(there && tier === 'winsup')(
    'L24b §5.31, L05 AC 22: asks the bridge of this desktop over a port, with koda-hook.exe',
    { timeout: 240_000 },
    async () => {
      const s = await agentWithHost({ resourcesDir: resourcesWithHelpers('win32-x64') });
      const { capabilities } = await s.t.client.hosts.get({ id: s.id });
      expect(capabilities?.windows).toMatchObject({ driver: 'winsup', cliHelper: true });
      const { session } = await cliAgent(s, 'claude-cli', 'ask', signedIn);
      // The programs of this computer find the helper under the name that Windows has for it.
      const at = join(system.home, '.koda', 'bin');
      for (const sha of readdirSync(at)) {
        const file = join(at, sha, 'koda-hook.exe');
        if (existsSync(file))
          writeFileSync(
            join(system.home, '..', 'bin', windowsName(file)),
            `#!/bin/sh\nexec '${runner}' '${file}' "$@"\n`,
            { mode: 0o755 },
          );
      }
      const use = { use: 'Bash', with: { command: 'touch x' } };
      const conversation = await session();
      const runId = await turn(s, conversation, steps({ tools: 1 }, use, use));
      await answers(s, runId, 'allow-once');
      const { command, args } = hook(started(system.home));
      expect(command).toMatch(/^Z:\\.*\\\.koda\\bin\\[0-9a-f]{64}\\koda-hook\.exe$/);
      expect(args.slice(0, 2)).toEqual(['mcp', '--port']);
      const token = args.at(-1) ?? '';
      expect(token).toMatch(/\\run\\rts\\prc_\w+\\bridge\.token$/);
      const key = readFileSync(ownName(token), 'utf8').trim();
      expect(JSON.stringify([system.ran, cliLog(system.home)])).not.toContain(key);
      await answers(s, runId, 'deny');
      await runs(s, runId, { status: 'completed' });
      const [tools, first, second] = answer(s, runId);
      expect(tools).toContain('approve');
      expect([first, second]).toEqual(['allow', 'deny']);
      expect(notices(s, runId)).toEqual([]);

      await s.t.client.hosts.disconnect({ id: s.id });
      await during(s, s.t.client.hosts.connect({ id: s.id }));
      expect(existsSync(ownName(token))).toBe(false);
    },
  );

  it.runIf(there && tier === 'powershell')(
    'L24b §5.31 item 6: without the helper it may only plan, and a login has a folder of its own',
    { timeout: 240_000 },
    async () => {
      const s = await agentWithHost();
      const { capabilities } = await s.t.client.hosts.get({ id: s.id });
      expect(capabilities?.windows).toMatchObject({ driver: 'powershell', cliHelper: false });
      const { session } = await cliAgent(s, 'claude-cli', 'plan', signedIn);
      const runId = await turn(s, await session(), steps({ tools: 1 }));
      await runs(s, runId, { status: 'completed' });
      expect(answer(s, runId)).toEqual(['no server']);
      expect(notices(s, runId)).toEqual(['run.notice.helper_unavailable']);

      const { runtimes, providers } = s.t.client;
      const { value } = await during(
        s,
        runtimes.addLogin({ runtime: 'claude-cli', hostId: s.id, isolated: true }),
      );
      const [namespace = ''] = readdirSync(join(system.home, '.koda', 'n'));
      const logins = join(system.home, '.koda', 'n', namespace, 'cli');
      expect(readdirSync(logins)).toEqual([value.credentialId]);

      // The person signs in there, in the folder of this login alone.
      const status = async () =>
        (await runtimes.list({ hostId: s.id }))
          .flatMap(({ credentials }) => credentials)
          .find(({ id }) => id === value.credentialId)?.status;
      expect(await status()).toBe('signed-out');
      await during(s, runtimes.signIn({ credentialId: value.credentialId }));
      const wait = { timeout: 60_000, interval: 200 };
      await expect
        .poll(() => {
          s.t.clock.advance(50);
          return visit('http://127.0.0.1:1455/callback').catch(() => null);
        }, wait)
        .toBe('signed in');
      await expect
        .poll(async () => {
          s.t.clock.advance(50);
          return status();
        }, wait)
        .toBe('ok');
      expect(existsSync(join(logins, value.credentialId, 'signed-in'))).toBe(true);
      await during(s, providers.removeCredential({ id: value.credentialId }));
      await expect
        .poll(
          () => {
            s.t.clock.advance(50);
            return readdirSync(logins);
          },
          { timeout: 20_000, interval: 50 },
        )
        .toEqual([]);
    },
  );
});
