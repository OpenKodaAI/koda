import { get } from 'node:http';
import { afterAll, beforeAll, expect, it, onTestFinished } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import {
  buildImage,
  describeSsh,
  startSshContainer,
  type SshContainer,
} from '../../../../test/ssh-container';
import { desktopFixture, POLL, turn } from './m4-fixture';
import { call, done, withHostAgent } from './m10-host-agent-fixture';
import { hostsOf } from './m10-hosts-fixture';

/** The composed Core with a host behind OpenSSH, with the tools of Debian 11 or of Alpine. */

const provider = () => startFakeProviderServer([...defaultRoutes]);
const desktop = desktopFixture(provider);
const size = { cols: 80, rows: 24 };
const repoId = 'rep_01JF0000000000000000000000';
const worktreeId = 'wtr_01JF0000000000000000000000';
const root = '/home/dev/work';
const read = (url: string) =>
  new Promise<string>((resolve, reject) => {
    get(url, (answer) => {
      let text = '';
      answer.on('data', (part: Buffer) => (text += part.toString())).on('end', () => resolve(text));
    }).on('error', reject);
  });

describeSsh('a host behind OpenSSH in the composed Core', () => {
  let container: SshContainer;
  beforeAll(async () => {
    container = await startSshContainer({ image: await buildImage('host') });
    await as(`mkdir ${root}`);
  }, 600_000);
  afterAll(() => container?.close());
  const as = (script: string) => container.run(['sh', '-c', script], { user: 'dev' });

  const agentWithHost = withHostAgent(provider, () => ({
    key: container.key,
    server: {
      ...container.link,
      username: 'dev',
      hostKey: { fingerprint: container.hostFingerprint },
      link: container.link,
      home: '/home/dev',
    },
  }));

  it('L29 AC 18, S11: a run without anything of Koda on the host waits for a lost link and completes', async () => {
    const { t, folder, session, send, becomes, calls, reconnects } = await agentWithHost();
    const later = { ...call('shell', { command: 'cat one > two' }), delayMs: 5_000 };
    await t.load([
      turn([call('write_file', { path: 'one', content: 'from Koda' })]),
      turn([later]),
      done,
    ]);
    const { runId } = await send(await session(), 'Write, then copy');
    await expect
      .poll(() => {
        t.clock.advance(0);
        return calls(runId);
      }, POLL)
      .toMatchObject([{ status: 'done' }]);
    container.link.cut({ refuse: true });
    t.clock.advance(5_000);
    await becomes(runId, { status: 'held', hold_reason: 'offline' });
    container.link.restore();
    await reconnects(runId);
    expect(calls(runId)).toMatchObject([{ status: 'done' }, { status: 'done' }]);
    expect(await as(`cat ${folder}/two`)).toBe('from Koda');
  });

  async function open() {
    const t = await desktop();
    const hosts = hostsOf(t, container.key);
    const id = await hosts.add('studio', { ...container.link, username: 'dev' });
    await hosts.trust(id, { hostKey: { fingerprint: container.hostFingerprint } });
    await expect
      .poll(async () => {
        t.clock.advance(0);
        return (await t.client.hosts.get({ id })).capabilities?.tmux;
      }, POLL)
      .toBe(true);
    /** The clock of the desktop goes on while something is under way. */
    async function during<T>(work: Promise<T>): Promise<T> {
      let settled = false;
      const end = () => (settled = true);
      work.then(end, end);
      const step = () => {
        if (!settled) t.clock.advance(50);
        return settled;
      };
      await expect.poll(step, POLL).toBe(true);
      return work;
    }
    return { t, hosts, id, during };
  }

  it('L24b AC 17: a page of the host opens through a port of this computer', async () => {
    const { t, id, during } = await open();
    const page = `#!/bin/sh
read -r line
printf 'HTTP/1.0 200 OK\\r\\n\\r\\nfrom there'
`;
    await container.put('dev', '/home/dev/page', page, '700');
    const listen = 'TCP-LISTEN:8321,bind=127.0.0.1,fork,reuseaddr';
    await as(`setsid socat ${listen} EXEC:/home/dev/page > /dev/null 2>&1 < /dev/null &`);
    await expect
      .poll(() => container.exec(['sh', '-c', 'ss -ltn | grep -c :8321']).then(({ code }) => code))
      .toBe(0);
    const { value } = await during(
      t.client.hosts.forwards.open({ hostId: id, remotePort: 8321, remoteHost: '127.0.0.1' }),
    );
    expect(await read(`http://127.0.0.1:${value.localPort}`)).toBe('from there');
    await during(t.client.hosts.forwards.close({ id: value.id }));
    await expect(read(`http://127.0.0.1:${value.localPort}`)).rejects.toThrow('ECONNREFUSED');
  });

  it('L24b AC 20, L24b AC 79: a terminal lives through a lost link in tmux, and is gone when it is closed', async () => {
    const { t, hosts, id, during } = await open();
    t.db
      .prepare(
        `insert into repos (id, path, name, owner, object_format, default_branch, host_id,
           created_at, updated_at) values (?, ?, 'project', 'local', 'sha1', 'main', ?, 0, 0)`,
      )
      .run(repoId, root, id);
    t.db
      .prepare(
        `insert into worktrees (id, repo_id, name, path, branch, base_branch, origin_kind,
           is_primary, state, created_at, updated_at)
         values (?, ?, 'main', ?, 'main', 'main', 'primary', 1, 'ready', 0, 0)`,
      )
      .run(worktreeId, repoId, root);
    onTestFinished(() => void container.exec(['tmux', 'kill-server'], { user: 'dev' }));
    const { value: terminal } = await during(t.client.code.createTerminal({ ...size, worktreeId }));
    const state = () =>
      t.db.prepare('select state from terminals where id = ?').pluck().get(terminal.id);
    const type = (line: string) =>
      t.client.code.writeTerminal({ id: terminal.id, data: `${line}\r` });
    const file = (name: string) => () => {
      t.clock.advance(0);
      return as(`cat ${root}/${name} 2> /dev/null || :`);
    };
    const name = `koda-${terminal.id}`;
    await type('echo $$ > before');
    await expect.poll(file('before'), POLL).toMatch(/^\d+\n$/);
    expect(await as('tmux list-sessions -F "#{session_name} #{status}"')).toBe(`${name} off\n`);

    container.link.cut();
    await expect
      .poll(() => {
        t.clock.advance(0);
        return state();
      }, POLL)
      .toBe('lost');
    expect(await as(`tmux has-session -t =${name} && echo there`)).toBe('there\n');
    container.link.restore();
    await expect
      .poll(async () => {
        t.clock.advance((await hosts.state(id)) === 'backoff' ? 5_000 : 50);
        return state();
      }, POLL)
      .toBe('running');
    await type('echo $$ > after');
    await expect.poll(file('after'), POLL).toBe(await file('before')());

    await during(t.client.code.closeTerminal({ id: terminal.id }));
    const left = await container.exec(['tmux', 'list-sessions'], { user: 'dev' });
    expect(left.out).not.toContain('koda-');
  });
});
