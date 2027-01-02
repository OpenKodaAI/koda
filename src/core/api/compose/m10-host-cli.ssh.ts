import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { FLOOD, IMPOSTOR, MODES, RELAY, REPLAY } from '../../../../test/fixtures/bridge-attacks';
import { resourcesWithHelpers } from '../../../../test/fixtures/host-helpers';
import { HOST_CLI, hostCliScript, visit } from '../../../../test/fixtures/m10-host-cli';
import {
  buildImage,
  describeSsh,
  startSshContainer,
  type SshContainer,
} from '../../../../test/ssh-container';
import { realClock } from '../../kernel';
import { withHostAgent } from './m10-host-agent-fixture';
import {
  answer,
  answers,
  cliAgent,
  during,
  entriesOf,
  hook,
  notices,
  runs,
  steps,
  turn,
} from './m10-host-cli-fixture';
import { POLL } from './m4-fixture';

/** The agent CLIs of a host behind OpenSSH, as another user of that computer sees them (S18). */

const HOME = '/home/dev';
const NODE = '/usr/local/bin/fixture-node';
/** An official build runs in the container. A Node that was built for a newer system does not. */
const PROGRAM = process.env['KODA_HOST_NODE'] ?? process.execPath;

/** One computer, whose server has these settings. */
function computer(sshd: readonly string[]) {
  let container: SshContainer;
  beforeAll(async () => {
    container = await startSshContainer({ image: await buildImage('host'), sshd });
    await container.put('dev', `${HOME}/bin/node`, readFileSync(PROGRAM), '755');
    // Fails here and not as a CLI that nobody finds.
    await container.run([`${HOME}/bin/node`, '--version'], { user: 'dev' });
    // Another user runs the same program.
    await container.run(['cp', `${HOME}/bin/node`, NODE]);
    await container.put('dev', `${HOME}/cli.mjs`, HOST_CLI);
    const path = `PATH='${HOME}/bin:/usr/bin:/bin'; export PATH\n`;
    await container.put('dev', `${HOME}/.profile`, path);
    for (const kind of ['claude', 'codex'] as const) {
      const script = hostCliScript(`${HOME}/bin/node`, `${HOME}/cli.mjs`, kind);
      await container.put('dev', `${HOME}/bin/${kind}`, `#!/bin/sh\n${script}\n`, '755');
    }
  }, 600_000);
  afterAll(() => container?.close());

  const agentWithHost = withHostAgent(
    () => startFakeProviderServer([...defaultRoutes]),
    () => ({
      key: container.key,
      server: {
        ...container.link,
        username: 'dev',
        hostKey: { fingerprint: container.hostFingerprint },
        link: container.link,
        home: HOME,
      },
    }),
    (home) => ({ discovery: 'path', env: { HOME: home, PATH: home } }),
  );
  return async function open() {
    const as = (script: string, user: 'dev' | 'other' = 'dev') =>
      container.run(['sh', '-c', script], { user });
    await as(`rm -rf ${HOME}/cli-log ${HOME}/.claude ${HOME}/.codex`);
    const s = await agentWithHost({ resourcesDir: resourcesWithHelpers('linux-x64') });
    // The clock of the desktop goes on, so that its heartbeats reach the host.
    let stop: () => void = () => undefined;
    const tick = () => {
      s.t.clock.advance(100);
      stop = realClock.setTimer(100, tick);
    };
    tick();
    onTestFinished(() => stop());
    const program = async (user: 'dev' | 'other', name: string, text: string) => {
      const file = `/tmp/${name}-${String(realClock.now())}.cjs`;
      await container.put(user, file, text);
      return file;
    };
    return {
      ...s,
      container,
      as,
      root: (script: string) => container.run(['sh', '-c', script]),
      cli: (kind: 'claude-cli' | 'codex', mode?: 'ask' | 'plan') =>
        cliAgent(s, kind, mode, async (folder) => {
          await as(`mkdir -p ${folder} && : > ${folder}/signed-in`);
        }),
      log: async () => entriesOf(await as(`cat ${HOME}/cli-log`)),
      /** Runs a program there until the test is over. */
      async keeps(user: 'dev' | 'other', name: string, text: string, args: string) {
        const file = await program(user, name, text);
        await as(`setsid ${NODE} ${file} ${args} > /dev/null 2>&1 < /dev/null &`, user);
        onTestFinished(async () => {
          await container.exec(['pkill', '-f', file]);
        });
      },
      async says(user: 'dev' | 'other', name: string, text: string, args: string) {
        return as(`${NODE} ${await program(user, name, text)} ${args}`, user);
      },
    };
  };
}
type There = Awaited<ReturnType<ReturnType<typeof computer>>>;

async function firstStart(s: There) {
  const entry = (await s.log()).find(({ config }) => config);
  if (!entry) throw new Error('no CLI started');
  return entry;
}
const ask = (command: string) => ({ use: 'Bash', with: { command } });
const hello = {
  protocolVersion: '2025-06-18',
  capabilities: {},
  clientInfo: { name: 'x', version: '1' },
};
const CALLS = [
  { jsonrpc: '2.0', id: 1, method: 'initialize', params: hello },
  { jsonrpc: '2.0', id: 2, method: 'tools/list', params: { cursor: 'CANARY-OF-A-CALL' } },
]
  .map((frame) => `${JSON.stringify(frame)}\n`)
  .join('');

describeSsh('the agent CLIs of a host behind OpenSSH', () => {
  describe('with every forward', () => {
    const open = computer([]);

    it('L24b AC 22, S18: Claude Code asks through a socket, and no key leaves its private file', async () => {
      const s = await open();
      const { session } = await s.cli('claude-cli');
      const folder = (await s.as(`cd ${HOME}/.koda/n/*/run && pwd`)).trim();
      await s.keeps('dev', 'modes', MODES, `${folder}/rts /tmp/modes`);
      await expect.poll(() => s.root('ls /tmp')).toMatch(/^modes$/m);
      const runId = await turn(s, await session(), steps({ tools: 1 }, ask('ls'), ask('ls')));
      await answers(s, runId, 'allow-once');

      const { args, command } = hook(await firstStart(s));
      expect(command).toMatch(/\/koda-hook$/);
      expect(args.slice(0, 2)).toEqual(['mcp', '--socket']);
      const token = args.at(-1) ?? '';
      const own = dirname(token);
      expect((await s.as(`stat -c '%a %n' ${own}/*`)).match(/^600 /gm)).toHaveLength(4);
      expect((await s.as(`stat -c %a ${own}`)).trim()).toBe('700');
      const modes = (await s.as('cat /tmp/modes')).trim().split('\n').sort();
      expect(modes).toEqual([
        'bridge.token 600',
        'instructions.txt 600',
        'mcp.json 600',
        'settings.json 600',
      ]);

      const key = (await s.as(`cat ${token}`)).trim();
      expect(key.length).toBeGreaterThan(20);
      const processes = await s.root('ps -eo args');
      expect(processes).toContain('koda-hook');
      expect(processes.includes(key)).toBe(false);
      expect((await s.as(`grep -rlF -- '${key}' ~/.koda || true`)).trim()).toBe(token);
      // Another user of the computer reaches none of it.
      const other = await s.container.exec(['cat', token], { user: 'other' });
      expect(other.code).not.toBe(0);

      await answers(s, runId, 'deny');
      await runs(s, runId, { status: 'completed' });
      const [tools, ...decided] = answer(s, runId);
      expect(tools).toContain('approve');
      expect(decided).toEqual(['allow', 'deny']);
      await s.t.client.hosts.disconnect({ id: s.id });
      await expect.poll(() => s.as(`ls -A ${folder}/rts`), { timeout: 20_000 }).toBe('');
    }, 180_000);

    it('L24b AC 67: the port of a login on the host opens here, and closes with its terminal', async () => {
      const s = await open();
      const { runtimes, code } = s.t.client;
      await during(s, runtimes.detect({ kind: 'codex', hostId: s.id }));
      await runtimes.setFlag({ kind: 'codex', enabled: true, disclosureVersion: 1 });
      const add = async () =>
        (await during(s, runtimes.addLogin({ runtime: 'codex', hostId: s.id, isolated: true })))
          .value.credentialId;
      const status = async (credentialId: string) =>
        (await runtimes.list({ hostId: s.id }))
          .find(({ kind }) => kind === 'codex')
          ?.credentials.find(({ id }) => id === credentialId)?.status;
      const page = (path: string) => visit(`http://127.0.0.1:1455/${path}`).catch(() => 'no page');

      const first = await add();
      expect(await status(first)).toBe('signed-out');
      expect(await page('')).toBe('no page');
      await during(s, runtimes.signIn({ credentialId: first }));
      await expect.poll(() => page('callback'), POLL).toBe('signed in');
      await expect.poll(() => status(first), POLL).toBe('ok');
      expect(await page('')).toBe('no page');

      // Somebody here has the port.
      const taken = createServer();
      await new Promise<void>((resolve) => taken.listen(1455, '127.0.0.1', resolve));
      onTestFinished(() => void taken.close());
      const { terminalId } = (await during(s, runtimes.signIn({ credentialId: await add() })))
        .value;
      const said = async () =>
        (await code.listTerminals({})).find(({ id }) => id === terminalId)?.signInNotices;
      await expect
        .poll(said, POLL)
        .toMatchObject([{ code: 'runtime.sign_in_port_busy', params: { port: 1455 } }]);
    }, 120_000);
  });

  describe('without forwards of sockets', () => {
    const open = computer(['AllowStreamLocalForwarding no']);

    it('L24b AC 22, 80, 89, L28 AC 20: over TCP a replay, a flood of another user and a fake listener get nothing', async () => {
      const s = await open();
      const { session } = await s.cli('claude-cli');
      const conversation = await session();
      const runId = await turn(s, conversation, steps({ tools: 1 }, ask('ls')));
      await answers(s, runId, 'allow-once');
      await runs(s, runId, { status: 'completed' });
      expect(answer(s, runId)[1]).toBe('allow');
      const entry = hook(await firstStart(s));
      expect(entry.args.slice(0, 2)).toEqual(['mcp', '--port']);
      const [, , port = '', ...rest] = entry.args;
      const helper = async (at: string, more = rest) =>
        (
          await s.container.exec([entry.command, 'mcp', '--port', at, ...more], {
            user: 'dev',
            input: CALLS,
          })
        ).out;

      // A connection that was good is worth nothing the second time.
      await s.keeps('dev', 'relay', RELAY, `18455 ${port} /tmp/heard`);
      await expect.poll(() => s.root('ss -ltn')).toContain(':18455');
      expect(await helper('18455')).toContain('"id":2');
      await expect.poll(() => s.as('cat /tmp/heard')).toContain('CANARY-OF-A-CALL');
      const replayed = await s.says('dev', 'replay', REPLAY, `${port} /tmp/heard`);
      expect(replayed).toMatch(/ 401 /);
      expect(replayed).not.toContain('"id":2');

      const rejected = s.t.db
        .prepare("select count(*) from events where name = 'runtime.bridge_rejected'")
        .pluck();
      const before = rejected.get() as number;
      const during = async () => {
        const use = { call: 'list_dir', with: { path: '.' } };
        const next = await turn(s, conversation, steps(use));
        await runs(s, next, { status: 'completed' });
        return answer(s, next);
      };
      const [said, called] = await Promise.all([
        s.says('other', 'flood', FLOOD, `${port} 6`),
        during(),
      ]);
      const counted = JSON.parse(said) as Record<string, number>;
      expect(Object.keys(counted).filter((code) => code !== '401' && code !== 'none')).toEqual([]);
      expect(counted['401']).toBeGreaterThan(200);
      expect(called).toHaveLength(1);
      expect(called[0]).not.toMatch(/^(error|refused)/);
      // At most one row in a minute. The end of one minute can lie in the flood.
      expect((rejected.get() as number) - before).toBeLessThanOrEqual(1);

      // The port of a session that is over belongs to anybody.
      const kept = `${HOME}/kept/bridge.token`;
      // The helper reads a key only from a folder that nobody else can open.
      await s.as(`mkdir -m 700 ${HOME}/kept && cp -p ${rest.at(-1) ?? ''} ${kept}`);
      onTestFinished(async () => {
        await s.as(`rm -rf ${HOME}/kept`);
      });
      await s.t.client.hosts.disconnect({ id: s.id });
      await expect.poll(() => s.root('ss -ltn'), POLL).not.toContain(`:${port} `);
      await s.keeps('other', 'impostor', IMPOSTOR, `${port} /tmp/impostor`);
      await expect.poll(() => s.root('ss -ltn')).toContain(`:${port} `);
      const fooled = await helper(port, [...rest.slice(0, -1), kept]);
      const heard = (await s.root('cat /tmp/impostor')).trim().split('\n');
      expect(heard[0]).toMatch(/^\/challenge \{.*"nonceC"/);
      expect(heard.filter((line) => !line.startsWith('/challenge '))).toEqual([]);
      expect(heard.join()).not.toContain('CANARY-OF-A-CALL');
      expect(fooled).not.toContain('"result"');
    }, 180_000);
  });

  describe('without any forward', () => {
    const open = computer(['AllowStreamLocalForwarding no', 'AllowTcpForwarding no']);

    it('L24b AC 22, L28 AC 20: Claude Code may plan or do all, and Codex still asks', async () => {
      const s = await open();
      const { runtimes } = s.t.client;
      const claude = await s.cli('claude-cli', 'plan');
      const runId = await turn(s, await claude.session(), steps({ tools: 1 }));
      await runs(s, runId, { status: 'completed' });
      expect(answer(s, runId)).toEqual(['no server']);
      expect(notices(s, runId)).toEqual(['run.notice.bridge_forward_refused']);
      const { credentialId } = claude;
      expect((await runtimes.capabilities({ credentialId })).permissionModes).toEqual([
        'plan',
        'full-access',
      ]);

      const codex = await s.cli('codex');
      const use = { use: 'commandExecution', with: { command: 'ls', cwd: HOME } };
      const second = await turn(s, await codex.session(), steps({ tools: 1 }, use));
      await answers(s, second, 'deny');
      await runs(s, second, { status: 'completed' });
      expect(answer(s, second)).toEqual(['no server', 'decline']);
      const modes = await runtimes.capabilities({ credentialId: codex.credentialId });
      expect(modes.permissionModes).toEqual(expect.arrayContaining(['ask', 'auto-edit']));
    }, 180_000);
  });
});
