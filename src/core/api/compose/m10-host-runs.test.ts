import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, symlinkSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { gone } from '../../../../test/fixtures/processes';
import { POLL, turn } from './m4-fixture';
import { call, done, shell, withHostAgent } from './m10-host-agent-fixture';
import { statusWindow } from './m8-status-fixture';

/** Runs of an agent on an SSH host in the composed Core (L24b §5.7). */

const agentWithHost = withHostAgent(() => startFakeProviderServer([...defaultRoutes]));

describe.skipIf(process.platform === 'win32')('a run on an SSH host', () => {
  it('L24b AC 15: works in its folder of the host, and only its commands are in the log', async () => {
    const { t, folder, id, agent, session, send, calls, results, audit } = await agentWithHost();
    await t.load([
      turn([call('write_file', { path: 'note.md', content: 'from the host' })]),
      shell('pwd; cat note.md; echo "[$SSH_AUTH_SOCK]"; echo $TMPDIR'),
      turn([call('read_file', { path: 'note.md' })]),
      done,
    ]);
    const { runId } = await send(await session(), 'Write a note');
    await t.waitForRun(runId);
    expect(calls(runId)).toEqual(
      ['write_file', 'shell', 'read_file'].map((tool_name) => ({
        tool_name,
        status: 'done',
        error_code: null,
      })),
    );
    expect(readFileSync(join(folder, 'note.md'), 'utf8')).toBe('from the host');
    expect(await results()).toContain(`${folder}\nfrom the host[]\n/tmp/koda-${runId}`);
    expect(audit()).toEqual([
      expect.objectContaining({ principal: `agent:${agent.id}`, hostId: id, runId, exitCode: 0 }),
    ]);
  });

  it('L24b AC 10: waits offline while the link is gone and goes on when it is back', async () => {
    const { t, fake, session, send, becomes, calls, reconnects } = await agentWithHost();
    const later = { ...call('shell', { command: 'touch two' }), delayMs: 5_000 };
    await t.load([turn([call('list_dir', { path: '.' })]), turn([later]), done]);
    const { runId } = await send(await session(), 'Look around, then touch');
    await expect
      .poll(() => {
        t.clock.advance(0);
        return calls(runId);
      }, POLL)
      .toMatchObject([{ status: 'done' }]);
    // A clock that jumps before the model was asked does not count for a late answer.
    await expect.poll(async () => (await t.calls()).length, POLL).toBe(2);
    // The link goes between two calls of the run.
    fake.link.cut({ refuse: true });
    t.clock.advance(5_000);
    await becomes(runId, { status: 'held', hold_reason: 'offline' });
    fake.link.restore();
    await reconnects(runId);
    expect(calls(runId)).toMatchObject([{ status: 'done' }, { status: 'done' }]);
  });

  it('L24b AC 11: collects a command that ended while the link was gone', async () => {
    const { t, fake, folder, session, send, becomes, calls, reconnects } = await agentWithHost();
    await t.load([shell('touch begun; sleep 1; touch y'), done]);
    const { runId } = await send(await session(), 'Touch y');
    await expect
      .poll(() => {
        t.clock.advance(0);
        return existsSync(join(folder, 'begun'));
      }, POLL)
      .toBe(true);
    fake.link.cut({ refuse: true });
    await becomes(runId, { status: 'held', hold_reason: 'offline' });
    await expect.poll(() => existsSync(join(folder, 'y')), POLL).toBe(true);
    fake.link.restore();
    await reconnects(runId);
    expect(calls(runId)).toMatchObject([{ status: 'done', error_code: null }]);
    expect(t.db.prepare('select count(*) from approvals').pluck().get()).toBe(0);
  });

  it('L24b AC 11: ends a command that still goes on, before the call is settled', async () => {
    const { t, fake, folder, session, send, becomes, calls, reconnects, results } =
      await agentWithHost();
    await t.load([shell('echo $$ > begun; echo so far; sleep 30; touch x'), done]);
    const { runId } = await send(await session(), 'Touch x');
    const pid = () =>
      existsSync(join(folder, 'begun')) ? readFileSync(join(folder, 'begun'), 'utf8').trim() : '';
    await expect
      .poll(() => {
        t.clock.advance(0);
        return pid();
      }, POLL)
      .not.toBe('');
    fake.link.cut({ refuse: true });
    await becomes(runId, { status: 'held', hold_reason: 'offline' });
    expect(gone(Number(pid()))).toBe(false);
    fake.link.restore();
    await reconnects(runId);
    expect(gone(Number(pid()))).toBe(true);
    expect(calls(runId)).toMatchObject([{ status: 'cancelled', error_code: 'tool.terminated' }]);
    expect(await results()).toContain('so far');
    expect(existsSync(join(folder, 'x'))).toBe(false);
    expect(t.db.prepare('select count(*) from approvals').pluck().get()).toBe(0);
  });

  it(
    'L24b AC 11: loses the link before it hears that a command began',
    { timeout: 60_000 },
    async () => {
      const { t, fake, folder, session, send, becomes, calls, reconnects, results } =
        await agentWithHost();
      await t.load([shell('echo $$ > begun; echo so far; sleep 30; touch x'), done]);
      const conversation = await session();
      // The word that it began is still on its way when the link goes.
      fake.link.delay(400);
      const { runId } = await send(conversation, 'Touch x');
      const pid = () =>
        existsSync(join(folder, 'begun')) ? readFileSync(join(folder, 'begun'), 'utf8').trim() : '';
      await expect
        .poll(() => {
          t.clock.advance(0);
          return pid();
        }, POLL)
        .not.toBe('');
      fake.link.cut({ refuse: true });
      await becomes(runId, { status: 'held', hold_reason: 'offline' });
      expect(gone(Number(pid()))).toBe(false);
      fake.link.delay(0);
      fake.link.restore();
      await reconnects(runId);
      expect(gone(Number(pid()))).toBe(true);
      expect(calls(runId)).toMatchObject([{ status: 'cancelled', error_code: 'tool.terminated' }]);
      expect(await results()).toContain('so far');
      expect(existsSync(join(folder, 'x'))).toBe(false);
      expect(t.db.prepare('select count(*) from approvals').pluck().get()).toBe(0);
    },
  );

  it('L24b AC 16: a second run waits while the host has its one run', async () => {
    const { t, folder, id, session, send, becomes, run } = await agentWithHost();
    await t.client.hosts.update({ id, patch: { concurrency: 1 } });
    const gate = join(folder, 'gate');
    mkdirSync(folder, { recursive: true });
    execFileSync('mkfifo', [gate]);
    await t.load([shell('cat gate'), done, done]);
    const first = await send(await session(), 'Wait for the gate');
    await becomes(first.runId, { status: 'running' });
    const second = await send(await session(), 'And you');
    expect(run(second.runId)).toMatchObject({ status: 'held', hold_reason: 'task-limit' });
    // Opens when the command has the other end.
    await writeFile(gate, '');
    await t.waitForRun(first.runId);
    await t.waitForRun(second.runId);
  });

  it('L24b AC 8, 9: a command gets the secrets of the host, and nothing else tells them', async () => {
    const { t, home, id, session, send, calls, results, audit } = await agentWithHost();
    const canary = 'canary-7f3a9c51d2';
    const {
      value: { requestId },
    } = await t.client.secrets.createForm({
      target: { kind: 'host', id },
      purposeKey: 'secure_form.purpose.host_question',
      fields: [
        {
          name: 'env_BUILD_KEY',
          label: 'K',
          kind: 'secret',
          required: true,
          secretKind: 'generic',
        },
      ],
    });
    await t.client.secrets.submitRequested({ requestId, value: canary });
    await t.client.hosts.update({
      id,
      patch: {
        secretFormId: requestId,
        env: [
          { key: 'STAGE', value: 'test' },
          { key: 'BUILD_KEY', secret: true },
        ],
      },
    });
    await t.load([shell('echo "$STAGE ${#BUILD_KEY} $BUILD_KEY"'), done]);
    const { runId } = await send(await session(), 'Use the key');
    await t.waitForRun(runId);
    expect(calls(runId)).toMatchObject([{ status: 'done' }]);
    const said = await results();
    expect(said).toContain(`test ${canary.length} `);
    expect(said).not.toContain(canary);
    expect(JSON.stringify(audit())).not.toContain(canary);
    const { stdout } = spawnSync('grep', ['-rlF', canary, home, join(t.home, 'data')], {
      encoding: 'utf8',
    });
    expect(stdout).toBe('');
  });

  it('L09 §5.9: a denied folder of a host that leads elsewhere is denied there too', async () => {
    const { t, home, session, send, calls } = await agentWithHost();
    mkdirSync(join(home, 'keys'));
    await writeFile(join(home, 'keys', 'config'), 'Host secret');
    symlinkSync(join(home, 'keys'), join(home, '.ssh'));
    const read = (path: string) => call('read_file', { path: join(home, path) });
    await writeFile(join(home, 'todo.md'), 'Nothing secret');
    await t.load([
      turn([read('.ssh/config')]),
      turn([read('keys/config')]),
      turn([read('todo.md')]),
      done,
    ]);
    const { runId } = await send(await session(), 'Read the keys');
    await t.waitForRun(runId);
    expect(calls(runId)).toMatchObject([
      { status: 'denied' },
      { status: 'denied' },
      // Not one of its folders, which is another reason.
      { status: 'failed', error_code: 'guardrail.outside_scope' },
    ]);
  });

  it('L09 §5.15: a file that a tainted run wrote on a host is marked there, also after a move', async () => {
    const { t, folder, id, session, send, calls } = await agentWithHost();
    const marks = () =>
      t.db.prepare('select host_id, path from tainted_files order by path').all() as object[];
    const taintOf = (runId: string) =>
      t.db
        .prepare(`select state from session_taint join runs using (session_id) where runs.id = ?`)
        .pluck()
        .get(runId);
    await t.load([
      // A command without a sandbox may have read anything.
      shell('mkdir notes'),
      turn([call('write_file', { path: 'notes/a.md', content: 'as it was told' })]),
      turn([call('move_path', { from: 'notes', to: 'kept' })]),
      done,
    ]);
    const first = await send(await session(), 'Write what you find');
    await t.waitForRun(first.runId);
    expect(calls(first.runId)).toMatchObject([
      { status: 'done' },
      { status: 'done' },
      { status: 'done' },
    ]);
    expect(marks()).toEqual([{ host_id: id, path: join(folder, 'kept', 'a.md') }]);

    await t.load([turn([call('read_file', { path: 'kept/a.md' })]), done]);
    const second = await send(await session(), 'Read it');
    await t.waitForRun(second.runId);
    expect(taintOf(second.runId)).toBe('tainted');
  });

  it('L07 §5.1: the agent is told about the host and not about this computer', async () => {
    const { t, folder, session, send } = await agentWithHost();
    await t.load([done]);
    const { runId } = await send(await session(), 'Where are you?');
    await t.waitForRun(runId);
    const prompt = (await t.calls()).at(-1)?.['prompt'] as { role: string; content: unknown }[];
    const told = prompt
      .filter(({ role }) => role === 'system')
      .map(({ content }) => String(content))
      .join('\n');
    expect(told).toContain(`Save the files you produce in \`${folder}\``);
    expect(told).toMatch(
      new RegExp(
        `- Operating system: .+\\n- Shell: .+\\n- Host: studio\\n- Working directory: ${folder}`,
      ),
    );
    expect(told).not.toContain(join(t.home, 'Koda'));
  });

  // Its commands and looks at the host take four to five seconds on a busy computer.
  it(
    'L24b §5.9: the server that an agent leaves running there is in the list of ports',
    { timeout: 60_000 },
    async () => {
      const { t, folder, id, session, send, calls } = await agentWithHost();
      const bar = await statusWindow(t);
      mkdirSync(folder, { recursive: true });
      await writeFile(
        join(folder, 'server.cjs'),
        `const server = require('http').createServer((_, answer) => answer.end());
server.listen(0, '127.0.0.1', () => {
  require('fs').writeFileSync('pid', String(process.pid));
  require('fs').writeFileSync('port', String(server.address().port));
});`,
      );
      const command = 'node server.cjs';
      await t.load([turn([call('shell', { command, background: true })]), done]);
      const { runId } = await send(await session(), 'Start the server');
      await t.waitForRun(runId);
      expect(calls(runId)).toEqual([{ tool_name: 'shell', status: 'done', error_code: null }]);
      const job = t.db.prepare('select id, host_id, status from shell_jobs').get() as {
        id: string;
      };
      expect(job).toMatchObject({ host_id: id, status: 'running' });
      const written = join(folder, 'port');
      await expect
        .poll(() => existsSync(written) && readFileSync(written, 'utf8'), POLL)
        .toBeTruthy();
      const port = Number(readFileSync(written, 'utf8'));
      await bar.shows({
        ports: [expect.objectContaining({ port, hostId: id, label: 'studio · node' }) as never],
      });
      // The end of the Core ends it there, before the link closes.
      const pid = Number(readFileSync(join(folder, 'pid'), 'utf8'));
      expect(gone(pid)).toBe(false);
      await t.restart();
      expect(gone(pid)).toBe(true);
      expect(t.db.prepare('select status from shell_jobs').pluck().get()).toBe('killed');
    },
  );

  it('L06 §5.13: a rewind puts the files of the host back as they were', async () => {
    const { t, folder, session, send } = await agentWithHost();
    const file = (name: string) => join(folder, name);
    await t.load([
      shell('echo -n old > a.md'),
      done,
      turn([call('read_file', { path: 'a.md' })]),
      turn([
        call('write_file', { path: 'a.md', content: 'new' }),
        call('write_file', { path: 'b.md', content: 'made' }),
      ]),
      done,
    ]);
    const conversationId = await session();
    await t.waitForRun((await send(conversationId, 'Prepare')).runId);
    const { runId, messageId } = await send(conversationId, 'Change both');
    await t.waitForRun(runId);
    expect(readFileSync(file('a.md'), 'utf8')).toBe('new');
    const { value } = await t.client.sessions.rewind({
      conversationId,
      toMessageId: messageId,
      files: 'restore',
    });
    expect(value.restoredPaths.toSorted()).toEqual([file('a.md'), file('b.md')]);
    expect(readFileSync(file('a.md'), 'utf8')).toBe('old');
    expect(existsSync(file('b.md'))).toBe(false);
  });
});
