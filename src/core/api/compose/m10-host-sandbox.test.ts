import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { makeCanary } from '../../../../test/canaries';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { POLL } from './m4-fixture';
import { done, shell, withHostAgent } from './m10-host-agent-fixture';

/** The sandbox of a host around the commands of an agent, in the composed Core (L24b §5.7). */

const provider = () => startFakeProviderServer([...defaultRoutes]);
const agentWithHost = withHostAgent(provider);
const namespaces = ['--unshare-all', '--ro-bind', '/', '/', '--proc', '/proc', 'true'];
const able = process.platform === 'linux' && spawnSync('bwrap', namespaces).status === 0;

type Setup = Awaited<ReturnType<typeof agentWithHost>>;
const approvals = ({ t }: Setup) =>
  t.db
    .prepare('select id, kind, state, target, details, reason_codes from approvals order by rowid')
    .all() as {
    id: `apr_${string}`;
    kind: string;
    state: string;
    target: string | null;
    details: string;
    reason_codes: string;
  }[];
const taintOf = ({ t }: Setup, runId: string) =>
  t.db
    .prepare('select state from session_taint join runs using (session_id) where runs.id = ?')
    .pluck()
    .get(runId);
const asks = async (s: Setup, count: number) => {
  await expect
    .poll(() => {
      s.t.clock.advance(0);
      return approvals(s).filter(({ state }) => state === 'pending');
    }, POLL)
    .toHaveLength(1);
  const all = approvals(s);
  expect(all).toHaveLength(count);
  return all[count - 1]!;
};
const targetOf = async ({ t, id }: Setup) =>
  (await t.client.guardrails.state({})).sandbox.find(({ target }) => target === id);

/** An address of this computer that is not the loopback one: a sandbox has one of those itself. */
const address = Object.values(networkInterfaces())
  .flat()
  .find((at) => at?.family === 'IPv4' && !at.internal)?.address;

/** A server of the network that no command of an agent may reach without a yes. */
async function server() {
  const seen: string[] = [];
  const http = createServer((request, answer) => {
    seen.push(request.url ?? '');
    answer.end('from the network');
  });
  await new Promise<void>((resolve) => http.listen(0, address, resolve));
  onTestFinished(() => void http.close());
  const at = http.address();
  return { seen, port: typeof at === 'object' && at ? at.port : 0 };
}
/** Files in the folder of the agent, as the words of a command are looked at before it starts. */
function scripts(folder: string, files: Readonly<Record<string, string>>): void {
  mkdirSync(folder, { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(join(folder, name), text);
}
const FETCH = `require('http')
  .get(process.argv[2], (answer) => {
    answer.pipe(process.stdout);
  })
  .on('error', ({ code }) => {
    console.log(code);
    process.exitCode = 7;
  });
`;
const fetching = (port: number, path = '') =>
  `node fetch.cjs http://${address ?? ''}:${port}/${path}`;

describe.skipIf(!able || !address)('the sandbox of a host', () => {
  it('L09 AC 48: a command works in its folder, and nowhere else', async () => {
    const s = await agentWithHost({ sandbox: 'real', accepted: false });
    const { t, home, folder, session, send, calls, results } = s;
    // Of its own, as the instructions and the tools that go to the model are in the results too.
    const secret = makeCanary();
    writeFileSync(join(home, 'secret'), secret);
    expect(await targetOf(s)).toMatchObject({ status: 'active', reasonKey: null });
    scripts(folder, {
      'out.cjs': `require('fs').writeFileSync(process.argv[2], 'outside')`,
      'in.cjs': `console.log(require('fs').readFileSync(process.argv[2], 'utf8'))`,
    });
    await t.load([
      shell('echo inside > one; cat one'),
      shell('node out.cjs "../../../two" || echo refused'),
      shell('node in.cjs "../../../secret" || echo hidden'),
      done,
    ]);
    const { runId } = await send(await session(), 'Write in both places');
    await t.waitForRun(runId);
    expect(calls(runId)).toMatchObject([
      { status: 'done' },
      { status: 'done' },
      { status: 'done' },
    ]);
    expect(readFileSync(join(folder, 'one'), 'utf8')).toBe('inside\n');
    expect(existsSync(join(home, 'two'))).toBe(false);
    expect(await results()).toMatch(/inside\n/);
    expect(await results()).toMatch(/refused\n/);
    expect(await results()).toMatch(/hidden\n/);
    expect(await results()).not.toContain(secret);
    // It had no network and read only what it may read, so nothing of the outside is in the session.
    expect(taintOf(s, runId) ?? 'trusted').toBe('trusted');
    expect(approvals(s)).toEqual([]);
  });

  it('L09 AC 48, 81: without a way to the proxy, one command gets the network of the host after a yes', async () => {
    const s = await agentWithHost({ sandbox: 'real', accepted: false });
    const { t, folder, session, send, id, results } = s;
    const { seen, port } = await server();
    scripts(folder, { 'fetch.cjs': FETCH });
    await t.load([
      shell(fetching(port)),
      shell(fetching(port)),
      shell(fetching(port, 'other')),
      done,
    ]);
    const { runId } = await send(await session(), 'Fetch it');

    const first = await asks(s, 1);
    expect(first).toMatchObject({ kind: 'egress', target: null });
    expect(JSON.parse(first.reason_codes)).toEqual(['host_network']);
    expect(JSON.stringify(JSON.parse(first.details))).toContain('studio');
    expect(JSON.stringify(JSON.parse(first.details))).toContain(String(port));
    expect(seen).toEqual([]);
    expect(taintOf(s, runId) ?? 'trusted').toBe('trusted');
    const { items: open } = await t.client.approvals.list({ kind: 'egress' });
    expect(open[0]).toMatchObject({ options: ['allow-once', 'deny'], alwaysOffered: false });

    // The same command goes through once. Another one is asked about for itself.
    await t.client.approvals.answer({ approvalId: first.id, answer: 'allow-once' });
    const second = await asks(s, 2);
    expect(seen).toEqual(['/']);
    expect(await results()).toContain('from the network');
    expect(taintOf(s, runId)).toBe('tainted');
    // What came in makes the next command a question of its own, and then its network is one.
    expect(second).toMatchObject({ kind: 'tool', reason_codes: '["tainted_sensitive"]' });
    await t.client.approvals.answer({ approvalId: second.id, answer: 'allow-once' });
    const third = await asks(s, 3);
    expect(third).toMatchObject({ kind: 'egress' });
    expect(third.details).toContain('other');
    await t.client.approvals.answer({ approvalId: third.id, answer: 'deny' });
    await t.waitForRun(runId);
    expect(seen).toEqual(['/']);
    expect(t.db.prepare("select payload from events where name = 'host.exec'").all()).toHaveLength(
      3,
    );
    expect(await targetOf(s)).toMatchObject({ target: id, status: 'active' });
  });

  it('L09 AC 48: a folder that cannot be closed denies the command, and says nothing of the host', async () => {
    const s = await agentWithHost({ sandbox: 'real', accepted: false });
    const { t, folder, session, send, calls } = s;
    // Its name takes two lines, so what protects it could protect another one.
    mkdirSync(join(folder, 'a\nb', '.git'), { recursive: true });
    await t.load([shell('echo x > one'), done]);
    const { runId } = await send(await session(), 'Write it');
    await t.waitForRun(runId);
    expect(calls(runId)).toMatchObject([{ error_code: 'guardrail.denied' }]);
    expect(existsSync(join(folder, 'one'))).toBe(false);
    expect(await targetOf(s)).toMatchObject({ status: 'active' });
  });

  it('L09 §5.15: a file that a tainted command wrote on a host is marked there', async () => {
    const s = await agentWithHost({ sandbox: 'real', accepted: false });
    const { t, id, folder, session, send } = s;
    scripts(folder, { 'fetch.cjs': FETCH, 'page.html': 'as it was told' });
    const { port } = await server();
    await t.load([shell(fetching(port)), shell(fetching(port)), shell('cp page.html kept'), done]);
    const { runId } = await send(await session(), 'Fetch, then copy');
    const { id: approval } = await asks(s, 1);
    await t.client.approvals.answer({ approvalId: approval, answer: 'allow-once' });
    const { id: copy } = await asks(s, 2);
    await t.client.approvals.answer({ approvalId: copy, answer: 'allow-once' });
    await t.waitForRun(runId);
    expect(
      t.db.prepare('select host_id, path from tainted_files order by path').all(),
    ).toContainEqual({ host_id: id, path: join(folder, 'kept') });
  });
});

describe.skipIf(process.platform === 'win32')('a host without a sandbox', () => {
  it('L09 AC 48: a command says that it has none, and asks once the session is tainted', async () => {
    const s = await agentWithHost({ accepted: false });
    const { t, id, session, send, calls } = s;
    expect(await targetOf(s)).toMatchObject({
      status: 'unsandboxed',
      reasonKey: expect.stringMatching(/^guardrails\.sandbox\.reason\./) as string,
      allowUnsandboxed: false,
    });
    await t.load([shell('echo one'), done]);
    const first = await send(await session(), 'Say it');
    // Until a person says yes to that, no mode lets a command through without a question.
    const early = await asks(s, 1);
    expect(early).toMatchObject({ kind: 'tool', reason_codes: '["mode_auto-edit"]' });
    expect(early.details).toContain('approval.flag.noSandbox');
    await t.client.approvals.answer({ approvalId: early.id, answer: 'allow-once' });
    await t.waitForRun(first.runId);

    await t.client.guardrails.setAllowUnsandboxed({ hostId: id, value: true, acknowledge: true });
    await t.load([shell('echo one'), shell('echo two'), done]);
    const { runId } = await send(await session(), 'Say both');
    const asked = await asks(s, 2);
    // What the first one read is unknown, so the second one is asked about even with full access.
    expect(taintOf(s, runId)).toBe('tainted');
    expect(asked).toMatchObject({ kind: 'tool', reason_codes: '["tainted_sensitive"]' });
    expect(asked.details).toContain('approval.flag.noSandbox');
    await t.client.approvals.answer({ approvalId: asked.id, answer: 'allow-once' });
    await t.waitForRun(runId);
    expect(calls(runId)).toMatchObject([{ status: 'done' }, { status: 'done' }]);
  });
});
