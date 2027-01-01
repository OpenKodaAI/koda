import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from 'vitest';
import { tableForm } from '../../../../test/fixtures/agent-validation-table';
import {
  chatCompletionCall,
  chatCompletionStream,
  defaultRoutes,
  startFakeProviderServer,
  type FakeProviderServer,
} from '../../../../test/fake-provider-http';
import { fingerprintOf } from '../../../../test/fake-ssh';
import { hasWindowsBundle, thisRelease, withWinsup } from '../../../../test/fixtures/host-bundle';
import { hostServer } from '../../../../test/fixtures/m10-host-mcp';
import { runs } from '../../../../test/fake-windows/runner';
import { withWindowsRelease } from '../../../../test/fixtures/windows-release';
import { windowsHost } from '../../../../test/ssh-windows';
import { realWindows, type RealWindows } from '../../hosts/posix/testing';
import { realClock } from '../../kernel';
import { coreLinksOf } from '../compose';
import { desktopFixture, type Desktop } from './m4-fixture';
import { hostSteps } from './m10-host-mcp-steps';
import { hostsOf } from './m10-hosts-fixture';
import { person, type Started } from './m10-mirror-mcp-fixture';

/**
 * Stdio MCP servers on a real Windows host, behind the OpenSSH Server of the runner (CI job
 * `ssh-windows`, L15 §5.15): with and without the helper of Koda, and with the Core of a release.
 * Node and npm are those of the runner. No registry is asked.
 */

const MINUTES = 60_000;
const PATIENCE = { timeout: 3 * MINUTES, interval: 100 };
const ARGS = ['two words', '"q" %PATH% & x', '^', 'end\\'];
/** A batch file reads its line again. `driver.ssh-win.ts` has the harder ones. */
const PLAIN = ['two words', 'a & b', '%PATH%', '^'];

let there: RealWindows;
beforeAll(async () => {
  there = await realWindows(false);
}, MINUTES);
afterAll(() => there?.close());

/** A desktop with the host, whose clock goes on while the host works. */
async function withHost(t: Desktop) {
  const { host, port, user: username, key, hostKey } = windowsHost();
  const privateKey = readFileSync(key, 'utf8');
  const hosts = hostsOf(t, { privateKey, publicKey: '', fingerprint: '' });
  const id = await hosts.add('windows', { host, port, username });
  let pause = () => {};
  const tick = () => {
    t.clock.advance(100);
    pause = realClock.setTimer(100, tick);
  };
  tick();
  onTestFinished(() => pause());
  const until = <T>(ask: () => T) => expect.poll(ask, PATIENCE);
  const trust = () => hosts.trust(id, { hostKey: { fingerprint: fingerprintOf(hostKey) } });
  return { id, until, trust };
}
/** The server as `studio.cmd`, the way npm writes a program, and as a batch file of a person. */
function tools() {
  const folder = there.folder('mcp');
  const log = join(folder, 'log');
  const script = hostServer(folder, log);
  writeFileSync(join(folder, 'studio.cmd'), '@ECHO off\r\n"%_prog%"  "%dp0%\\server.mjs" %*\r\n');
  writeFileSync(
    join(folder, 'plain.cmd'),
    `@echo off\r\n"${process.execPath}" "%~dp0server.mjs" %*\r\n`,
  );
  const started = () =>
    existsSync(log)
      ? readFileSync(log, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line) as Started & { env: string[] })
      : [];
  return { folder, script, started };
}
/** What the Core wrote down, for a reader that has only the log of the job. */
async function explained<T>(t: Desktop, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    const calls = t.db.prepare('select tool_name, status, error_code from tool_calls').all();
    const rows = t.db.prepare('select capabilities, last_error from hosts').all();
    const records = t.sink.records.filter(({ level }) => level !== 'debug').slice(-20);
    console.error(JSON.stringify([calls, rows, records]));
    throw error;
  }
}
/** The runner is an administrator and sees each program. */
const gone = (pid: number) =>
  !runs('tasklist.exe', '/NH', '/FI', `PID eq ${String(pid)}`).includes(` ${String(pid)} `);
const start = () => startFakeProviderServer([...defaultRoutes]);

/** The helper comes with a release, which this job builds. */
const TIERS = [...(hasWindowsBundle ? (['winsup'] as const) : []), 'powershell' as const];
it.each(TIERS.map((tier) => ({ tier })))(
  'L15 AC 33: a shim of npm and a batch file start as servers with $tier, and end with all they started',
  { timeout: 10 * MINUTES },
  async ({ tier }) => {
    const release = tier === 'winsup' ? withWinsup(thisRelease('win32-x64')) : null;
    const t = await desktopFixture(start, undefined, undefined, undefined, () =>
      release ? { outside: () => ({ resourcesDir: release.resourcesDir }) } : {},
    )(undefined, process.platform);
    await explained(t, async () => {
      const { id, until, trust } = await withHost(t);
      await trust();
      const about = async () => (await t.client.hosts.get({ id })).capabilities?.windows?.driver;
      await until(about).toBe(tier);
      const { folder, script, started } = tools();
      const { approve } = person({ t, until });
      const { mcp } = t.client;
      for (const [name, args] of [
        ['studio', ARGS],
        ['plain', PLAIN],
      ] as const) {
        const before = started().length;
        const made = await approve({
          ...{ name, transport: 'stdio', hostId: id, args: [...args] },
          launch: { kind: 'binary', command: join(folder, `${name}.cmd`) },
        });
        const { config } = await mcp.getServer({ id: made.id });
        if (name === 'studio') expect(config.args).toEqual([script, ...ARGS]);
        const [first] = started().slice(before);
        expect(first?.args).toEqual(args);
        // The desktop's own variables are not those of the host.
        expect(first?.env).not.toContain('KODA_SSH_WINDOWS');
        await mcp.stop({ id: made.id });
        await until(() => gone(first?.pid ?? 0)).toBe(true);
        await mcp.removeServer({ id: made.id });
      }
    });
  },
);

it(
  'L15 §5.15: the npm of the host installs a package without its script, with nothing of its user',
  { timeout: 10 * MINUTES },
  async () => {
    const { driver } = there;
    const steps = hostSteps(realClock, driver, {
      home: driver.home,
      isFile: async (path) => (await driver.files.stat(path))?.kind === 'file',
      read: (path, length) => driver.files.read(path, { offset: 0, length }).then(Buffer.from),
    });
    const signal = AbortSignal.timeout(9 * MINUTES);
    const node = await steps.runtime('node', 'node', signal);
    expect(node).toMatchObject({
      says: expect.stringMatching(/^v\d+\./) as string,
      npmSays: expect.stringMatching(/^\d+\./) as string,
    });
    if (!node) return;
    const source = there.folder('example');
    const ran = join(source, 'script-ran');
    const scripts = {
      postinstall: `node -e "require('fs').writeFileSync('${ran.replaceAll('\\', '/')}','')"`,
    };
    writeFileSync(
      join(source, 'package.json'),
      JSON.stringify({ name: 'example', version: '1.2.0', bin: 'index.js', scripts }),
    );
    writeFileSync(join(source, 'index.js'), '');
    const root = `${driver.home}\\.koda\\n\\${driver.namespace}\\mcp`;
    const place = `${root}\\pkgs\\npm\\example@1.2.0\\mcp_test-A`;
    await steps.make(place, null, signal);
    try {
      const project = Readable.from([Buffer.from('{"private":true}')]);
      await driver.upload(`${place}\\package.json`, project, { mode: 0o600, signal });
      const offline = ['--offline', '--no-audit', '--no-fund', '--install-links'];
      const args = [node.npm, 'install', '--ignore-scripts', ...offline, source];
      const at = { command: node.command, args, python: `${root}\\python`, cache: `${root}\\uv` };
      await steps.install(place, at, signal);
      const bin = `${place}\\node_modules\\example\\index.js`;
      expect((await driver.files.lstat(bin))?.kind).toBe('file');
      expect(existsSync(ran)).toBe(false);
      expect(await steps.look(place)).toMatch(/^[0-9a-f]{64}$/);
    } finally {
      await steps.remove(place);
    }
    expect(await driver.files.lstat(place)).toBeNull();
  },
);

describe.runIf(hasWindowsBundle)('with the Core of a release', () => {
  it(
    'L15 AC 33: the Core of a Windows host starts a server for its run, and the answer is of there',
    { timeout: 15 * MINUTES },
    async () => {
      let release: ReturnType<typeof thisRelease>;
      let server: FakeProviderServer | undefined;
      await withWindowsRelease(
        () => release.archive,
        async (url) => {
          release = withWinsup(thisRelease('win32-x64', url));
          const { version: appVersion, resourcesDir } = release;
          const t = await desktopFixture(
            async () => (server = await start()),
            ...[undefined, undefined, undefined],
            () => ({ config: () => ({ appVersion }), outside: () => ({ resourcesDir }) }),
          )(undefined, process.platform);
          await explained(t, async () => {
            const { id, until, trust } = await withHost(t);
            const { client } = t;
            await client.hosts.update({ id, patch: { mode: 'remote-core' } });
            await trust();
            const { jobId } = (await client.hosts.installCore({ id })).value;
            const errors: unknown[] = [];
            for await (const frame of await client.hosts.job({ jobId })) {
              if (frame.type === 'items')
                errors.push(...frame.items.flatMap(({ error }) => error ?? []));
              if (frame.type === 'end') break;
            }
            expect(errors).toEqual([]);
            await until(() => coreLinksOf(t.core).status(id).state).toBe('linked');
            let left: boolean;
            try {
              const { folder, started } = tools();
              const { tool } = await person({ t, until }).approve({
                ...{ name: 'there', transport: 'stdio', hostId: id, args: ARGS },
                launch: { kind: 'binary', command: join(folder, 'studio.cmd') },
              });
              const reviewed = started().length;
              const { providerId, modelId } = t.model;
              const permissions = {
                ...{ mode: 'full-access', audience: 'only-me', canSendMessages: false },
                ...{ canSpendMoney: false, canDeleteFiles: false, canPublish: false },
              };
              await client.guardrails.setAllowUnsandboxed({
                ...{ hostId: id, value: true, acknowledge: true },
              });
              const form = tableForm(providerId, { modelId, name: 'There', permissions });
              const agent = (await client.agents.create({ form })).value;
              const { value: talk } = await client.conversations.create({
                ...{ kind: 'session', title: 'There', agentIds: [agent.id], hostId: id },
              });
              const asks = chatCompletionCall('llama', tool);
              const says = chatCompletionStream('llama', 'It works');
              server?.script('POST', '/v1/chat/completions', asks, says);
              const { value } = await client.sessions.send({
                ...{ conversationId: talk.id, text: 'Look', uploadIds: [], delivery: 'queue' },
              });
              const run = t.db.prepare('select status from runs where id = ?').pluck();
              await until(() => run.get(value.runId ?? '')).toBe('completed');
              // The Core of the host started it a second time, and the model read what it said.
              const [own] = started().slice(reviewed);
              expect(own?.args).toEqual(ARGS);
              const body = JSON.stringify(server?.requests.at(-1)?.body);
              expect(body).toContain(`seen ${String(own?.pid)} `);
            } finally {
              // A Core that stays would also be there for the next test.
              const { removed, owed } = (await client.hosts.forget({ id })).value;
              if (!removed) console.error(JSON.stringify(owed));
              left = !removed;
            }
            expect(left).toBe(false);
          });
        },
      );
    },
  );
});
