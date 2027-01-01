import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { copilotPeer } from '../../../../test/fixtures/m6-copilot-peer';
import { hasHostHelpers, resourcesWithHelpers } from '../../../../test/fixtures/host-helpers';
import { sha256Hex } from '../../workspace';
import { programOf, withHostAgent } from './m10-host-agent-fixture';
import { POLL } from './m4-fixture';
import {
  answer,
  answers,
  cliAgent,
  cliLog,
  notices,
  hook,
  onlyFakes,
  runs,
  said,
  started,
  steps,
  turn,
} from './m10-host-cli-fixture';

/** Turns of the agent CLIs of an SSH host through the bridge of this desktop (L05 §5.14.2). */

type Options = NonNullable<Parameters<ReturnType<typeof withHostAgent>>[0]>;
const agentWithHost = withHostAgent(
  () => startFakeProviderServer([...defaultRoutes]),
  undefined,
  (home) => ({ discovery: 'path', env: { HOME: home, PATH: home } }),
);
const bare = (options: Options = {}) => agentWithHost({ before: onlyFakes, ...options });
const there = (options: Options = {}) =>
  bare({ resourcesDir: resourcesWithHelpers('linux-x64'), ...options });
it.skipIf(!hasHostHelpers)(
  'L05 AC 22: Claude Code on a host asks the bridge of this desktop through a socket',
  async () => {
    const s = await there();
    const { session } = await cliAgent(s, 'claude-cli');
    const conversation = await session();
    const file = join(s.home, 'by-hand');
    const use = { use: 'Bash', with: { command: `touch ${file}` } };
    const runId = await turn(s, conversation, steps({ tools: 1 }, use, use));
    await answers(s, runId, 'allow-once');
    // While it waits, its private files are there, and only for this user.
    const entry = started(s.home);
    const { command, args } = hook(entry);
    const folder = dirname(args.at(-1) ?? '');
    expect(folder).toMatch(/\/run\/rts\/prc_\w+$/);
    expect(statSync(folder).mode & 0o777).toBe(0o700);
    expect(readdirSync(folder).sort()).toEqual([
      'bridge.token',
      'instructions.txt',
      'mcp.json',
      'settings.json',
    ]);
    for (const name of readdirSync(folder))
      expect(statSync(join(folder, name)).mode & 0o777).toBe(0o600);
    expect(command).toMatch(/\/\.koda\/bin\/[0-9a-f]{64}\/koda-hook$/);
    expect(args.slice(0, 2)).toEqual(['mcp', '--socket']);
    const key = readFileSync(join(folder, 'bridge.token'), 'utf8').trim();
    expect(key.length).toBeGreaterThan(20);
    expect(JSON.stringify(s.fake)).not.toContain(key);
    expect(JSON.stringify(cliLog(s.home))).not.toContain(key);
    await answers(s, runId, 'deny');
    await runs(s, runId, { status: 'completed' });
    const [tools, first, second] = answer(s, runId);
    expect(tools).toContain('approve');
    expect((tools as string[]).length).toBeGreaterThan(1);
    expect([first, second]).toEqual(['allow', 'deny']);
    expect(entry.env?.filter((name) => /KEY|TOKEN|KODA/.test(name))).toEqual([]);

    // The next turn goes to the same process, and the end of the Core leaves nothing on the host.
    const next = await turn(s, conversation, 'Hello again');
    await runs(s, next, { status: 'completed' });
    expect(said(s, next)).toBe('hello from the host');
    expect(cliLog(s.home).filter(({ start }) => start)).toHaveLength(1);
    await s.t.client.hosts.disconnect({ id: s.id });
    await expect.poll(() => existsSync(folder), { timeout: 20_000 }).toBe(false);
  },
  60_000,
);

it.skipIf(!hasHostHelpers)(
  'L05 AC 22: Codex on a host has the tools of Koda, and asks on its own channel',
  async () => {
    const s = await there();
    const { session } = await cliAgent(s, 'codex');
    const use = { use: 'commandExecution', with: { command: 'touch /tmp/x', cwd: s.home } };
    const runId = await turn(s, await session(), steps({ tools: 1 }, use));
    await answers(s, runId, 'allow-once');
    await runs(s, runId, { status: 'completed' });
    const [tools, decision] = answer(s, runId);
    expect(tools).not.toContain('approve');
    expect((tools as string[]).length).toBeGreaterThan(0);
    expect(decision).toBe('accept');
    const thread = cliLog(s.home).find((entry) => entry.thread);
    if (!thread) throw new Error('no thread');
    expect(hook(thread).args.slice(0, 2)).toEqual(['mcp', '--socket']);
  },
  60_000,
);

it.skipIf(!hasHostHelpers).each([
  ['the server refuses a socket', { ssh: { forwarding: { streamLocal: false } } }],
  ['the path of a socket is too long', { deepHome: true }],
])(
  'L05 AC 22: goes over a port of the host where %s',
  async (_, options) => {
    const s = await there(options);
    const { session } = await cliAgent(s, 'claude-cli');
    const use = { use: 'Bash', with: { command: 'touch x' } };
    const runId = await turn(s, await session(), steps({ tools: 1 }, use));
    await answers(s, runId, 'allow-once');
    await runs(s, runId, { status: 'completed' });
    const [tools, decision] = answer(s, runId);
    expect(tools).toContain('approve');
    expect(decision).toBe('allow');
    expect(hook(started(s.home)).args.slice(0, 2)).toEqual(['mcp', '--port']);
    expect(notices(s, runId)).toEqual([]);
  },
  60_000,
);

it.skipIf(process.platform === 'win32')(
  'L05 AC 37: without a build of the helper Claude Code may only plan, under the shell',
  async () => {
    const s = await bare();
    const { session } = await cliAgent(s, 'claude-cli', 'plan');
    const conversation = await session();
    const runId = await turn(s, conversation, steps({ tools: 1 }));
    await runs(s, runId, { status: 'completed' });
    expect(answer(s, runId)).toEqual(['no server']);
    const again = await turn(s, conversation, 'Again');
    await runs(s, again, { status: 'completed' });
    // Said once in the session.
    expect([...notices(s, runId), ...notices(s, again)]).toEqual(['run.notice.helper_unavailable']);
  },
  60_000,
);

it.skipIf(!hasHostHelpers)(
  'L05 §5.14.7: a CLI on a host reads the attachments, and what it writes is marked',
  async () => {
    const s = await there();
    const { session, agentId } = await cliAgent(s, 'claude-cli');
    const { client, db } = s.t;
    const conversationId = await session();
    const folder = join(s.home, 'koda/agents', `runtime-${agentId.slice(-6).toLowerCase()}`);
    const body = Buffer.from('What was attached');
    const { uploadId } = (await client.uploads.begin({ name: 'notes.txt', size: body.length }))
      .value;
    await client.uploads.append({ uploadId, offset: 0, bytes: body.toString('base64') });
    await client.uploads.commit({ uploadId, sha256: sha256Hex(body) });
    // A command of Koda without a sandbox may have read anything, so the session is tainted.
    const text = steps(
      { call: 'shell', with: { command: 'true' } },
      { write: join(folder, 'by-the-cli.md') },
      { sleep: 200 },
    );
    const { runId } = (
      await client.sessions.send({ conversationId, text, uploadIds: [uploadId], delivery: 'queue' })
    ).value;
    if (!runId) throw new Error('nothing started');
    await answers(s, runId, 'allow-once');
    const attached = /\/\S+\/files-run_\w+\/\S+\.txt/.exec(
      cliLog(s.home).find((entry) => entry.turn)?.turn ?? '',
    )?.[0];
    if (!attached) throw new Error('the message names no file');
    expect(readFileSync(attached, 'utf8')).toContain('What was attached');
    expect(statSync(attached).mode & 0o777).toBe(0o600);
    await runs(s, runId, { status: 'completed' });
    expect(db.prepare('select host_id, path from tainted_files').all()).toContainEqual({
      host_id: s.id,
      path: join(folder, 'by-the-cli.md'),
    });
  },
  60_000,
);

it.skipIf(!hasHostHelpers)(
  'L05 AC 22, L28 AC 20: without any forward Claude Code may only plan, and Codex still asks',
  async () => {
    const s = await there({ ssh: { forwarding: false } });
    const claude = await cliAgent(s, 'claude-cli', 'plan');
    const runId = await turn(s, await claude.session(), steps({ tools: 1 }));
    await runs(s, runId, { status: 'completed' });
    expect(answer(s, runId)).toEqual(['no server']);
    expect(notices(s, runId)).toEqual(['run.notice.bridge_forward_refused']);
    const entry = started(s.home);
    expect(entry).toMatchObject({ mode: 'plan', config: {} });
    expect(entry.settings?.hooks).toBeUndefined();
    const { credentialId } = claude;
    const { runtimes } = s.t.client;
    expect((await runtimes.capabilities({ credentialId })).permissionModes).toEqual([
      'plan',
      'full-access',
    ]);

    const codex = await cliAgent(s, 'codex');
    const use = { use: 'commandExecution', with: { command: 'touch x', cwd: s.home } };
    const second = await turn(s, await codex.session(), steps({ tools: 1 }, use));
    await answers(s, second, 'deny');
    await runs(s, second, { status: 'completed' });
    expect(answer(s, second)).toEqual(['no server', 'decline']);
    expect(
      (await runtimes.capabilities({ credentialId: codex.credentialId })).permissionModes,
    ).toEqual(expect.arrayContaining(['ask', 'auto-edit']));
  },
  60_000,
);

it.skipIf(!hasHostHelpers)(
  'L05 §5.14.2: Copilot on a host is reached through a forward, which closes with its process',
  async () => {
    const token = 'COPILOT_CONNECTION_TOKEN';
    const s = await there({
      before(home) {
        onlyFakes(home);
        writeFileSync(join(home, 'peer.cjs'), copilotPeer('client'));
        programOf(home, 'copilot', `exec '${process.execPath}' '${home}/peer.cjs' "$@"`);
      },
    });
    const { session } = await cliAgent(s, 'copilot');
    const conversation = await session();
    for (const [n, text] of ['Check the café', 'Continue with résumé'].entries()) {
      const runId = await turn(s, conversation, text);
      await runs(s, runId, { status: 'completed' });
      expect(said(s, runId)).toBe(`Reply ${n + 1} — received`);
    }
    const [pid] = readFileSync(join(s.home, 'children'), 'utf8').trim().split('\n');
    // The program of the CLI has its connection token in its environment and not in its arguments.
    const command = readFileSync(`/proc/${pid}/cmdline`, 'utf8');
    const secret = readFileSync(`/proc/${pid}/environ`, 'utf8')
      .split('\0')
      .find((entry) => entry.startsWith(`${token}=`))
      ?.slice(token.length + 1);
    expect(secret?.length).toBeGreaterThan(20);
    expect(command).not.toContain(secret);
    await s.t.client.hosts.disconnect({ id: s.id });
    await expect.poll(() => existsSync(`/proc/${pid}`), POLL).toBe(false);
  },
);
