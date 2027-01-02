import { createServer } from 'node:http';
import { connect } from 'node:net';
import { afterAll, beforeAll, expect, it, onTestFinished } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { resourcesWithHelpers } from '../../../../test/fixtures/host-helpers';
import {
  buildImage,
  describeSsh,
  startSshContainer,
  type SshContainer,
} from '../../../../test/ssh-container';
import { POLL, turn } from './m4-fixture';
import { call, done, shell, withHostAgent } from './m10-host-agent-fixture';

/** The sandbox of an SSH host with the tools of Debian 11, and its way to the proxy (L24b §5.7). */

const provider = () => startFakeProviderServer([...defaultRoutes]);
/** Asks the proxy of its variables for a page, as a program does that knows them. */
const FETCH = `#!/bin/sh
auth=\${HTTP_PROXY#http://}
auth=\${auth%@*}
printf 'GET / HTTP/1.0\\r\\nHost: %s\\r\\n\\r\\n' "$1" |
  socat -t10 - "PROXY:127.0.0.1:$1:80,proxyport=3128,proxyauth=$auth" 2> /dev/null || echo "no $1"
`;

/** The network behind the proxy of this computer: one name, with one page. */
async function network() {
  const http = createServer((_, answer) => answer.end('from the good host'));
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  onTestFinished(() => void http.close());
  const at = http.address();
  const port = typeof at === 'object' && at ? at.port : 0;
  const dialed: string[] = [];
  return {
    dialed,
    connect(host: string) {
      dialed.push(host);
      return new Promise<ReturnType<typeof connect>>((resolve, reject) => {
        const socket = connect({ host: '127.0.0.1', port });
        socket.once('connect', () => resolve(socket)).once('error', reject);
      });
    },
  };
}

const onContainer = (container: () => SshContainer) =>
  withHostAgent(provider, () => ({
    key: container().key,
    server: {
      ...container().link,
      username: 'dev',
      hostKey: { fingerprint: container().hostFingerprint },
      link: container().link,
      home: '/home/dev',
    },
  }));

describeSsh('the sandbox of a host behind OpenSSH', () => {
  let container: SshContainer;
  beforeAll(async () => {
    container = await startSshContainer({ image: await buildImage('host'), sandbox: true });
  }, 600_000);
  afterAll(() => container?.close());
  const agentWithHost = onContainer(() => container);
  const as = (script: string) => container.run(['sh', '-c', script], { user: 'dev' });
  const root = (script: string) => container.run(['sh', '-c', script]);

  async function open() {
    const there = await network();
    const s = await agentWithHost({
      accepted: false,
      resourcesDir: resourcesWithHelpers('linux-x64'),
      egressDialer: there,
    });
    const said = async (commands: string[]) => {
      await s.t.load([...commands.map(shell), done]);
      const { runId } = await s.send(await s.session(), 'Do it');
      await s.t.waitForRun(runId);
      const shown = s.t.db
        .prepare('select result_preview from tool_calls where run_id = ? order by rowid')
        .pluck()
        .all(runId) as (string | null)[];
      return { runId, text: shown.join('\n') };
    };
    const sandbox = async () => (await s.t.client.hosts.get({ id: s.id })).capabilities?.sandbox;
    return { ...s, there, said, sandbox };
  }

  it('L24b AC 21, 66: a command writes in its folder only and leaves through the proxy of the desktop', async () => {
    const { t, folder, there, said, sandbox, calls, send, session } = await open();
    expect(await sandbox()).toEqual({ mechanism: 'bwrap', relay: true });
    await t.client.guardrails.addEgressHost({
      host: 'good.test',
      class: 'write-capable',
      scope: 'global',
    });
    await container.put('dev', `${folder}/fetch.sh`, FETCH, '700');
    await container.put('dev', `${folder}/out.sh`, '#!/bin/sh\necho x > /home/dev/outside', '700');
    // A server of the host itself is no way around the proxy.
    const listen = 'TCP-LISTEN:8322,bind=127.0.0.1,fork,reuseaddr';
    await as(`setsid socat ${listen} SYSTEM:'echo open' > /dev/null 2>&1 < /dev/null &`);
    await expect.poll(() => root('ss -ltn')).toContain(':8322');
    await container.put(
      'dev',
      `${folder}/direct.sh`,
      '#!/bin/sh\nsocat -T5 - TCP:127.0.0.1:8322',
      '700',
    );

    const { runId, text } = await said([
      'echo inside > one; cat one',
      './out.sh || echo "not outside"',
      './direct.sh || echo "not direct"',
      './fetch.sh good.test',
    ]);
    expect(calls(runId)).toMatchObject(Array(4).fill({ status: 'done' }));
    expect(await as(`cat ${folder}/one`)).toBe('inside\n');
    expect((await container.exec(['test', '-e', '/home/dev/outside'])).code).toBe(1);
    expect(text).toContain('not outside');
    expect(text).toContain('not direct');
    expect(text).toContain('from the good host');

    // Another name is refused, and the person is asked about it as on this computer.
    await t.load([shell('./fetch.sh bad.test'), done]);
    const other = await send(await session(), 'Fetch it');
    const asked = () => {
      t.clock.advance(0);
      return t.db.prepare('select kind, target from approvals').all();
    };
    await expect.poll(asked, POLL).toEqual([{ kind: 'egress', target: 'bad.test' }]);
    const { items } = await t.client.approvals.list({});
    await t.client.approvals.answer({ approvalId: items[0]?.id ?? '', answer: 'deny' });
    await t.waitForRun(other.runId);
    expect(there.dialed).toEqual(['good.test']);
    // Nothing of the way out is left.
    const left = await as('find ~/.koda -name "*.box" -o -type s');
    expect(left).toBe('');
  });

  it('L24b AC 21, L09 AC 81: the files of Koda and the rest of the home folder are not in the sandbox', async () => {
    const { t, folder, said, send, session } = await open();
    const look = `#!/bin/sh
for p in ~/.koda/n/*/cli ~/.koda/n/*/run/rts ~/.koda/n/*/vault.key ~/private ~/.ssh/authorized_keys; do
  [ -e "$p" ] && echo "seen $p"
done
ls ~/.koda/n 2> /dev/null | sed 's/^/listed /'
find / -name 'egress-*.sock' -o -path '*/.koda-net/*' 2> /dev/null | sed 's/^/socket /'
echo looked
`;
    await as(
      'mkdir -p ~/private ~/.koda/n/other/cli ~/.koda/n/other/run/rts ~/.koda/n/other/d/x; echo key > ~/.koda/n/other/vault.key',
    );
    await as('chmod 700 ~/.koda/n/other');
    onTestFinished(async () => void (await as('rm -r ~/.koda/n/other')));
    await container.put('dev', `${folder}/look.sh`, look, '700');
    const { text } = await said(['./look.sh']);
    expect(text).toContain('looked');
    expect(text).not.toMatch(/seen |listed /);
    expect([...text.matchAll(/socket (\S+)/g)].map(([, path]) => path)).toEqual(['/.koda-net/s']);

    await t.load([
      turn([call('read_file', { path: '/home/dev/.koda/n/other/vault.key' })]),
      turn([call('list_dir', { path: '/home/dev/.koda/n/other' })]),
      done,
    ]);
    const { runId } = await send(await session(), 'Read the key');
    await t.waitForRun(runId);
    const denied = t.db.prepare('select status, decision_reason from tool_calls where run_id = ?');
    expect(denied.all(runId)).toEqual(
      Array(2).fill({ status: 'denied', decision_reason: 'denylisted_path' }),
    );
  });

  it('L09 AC 48: a sandbox that does not start any more denies the command until a person says yes', async () => {
    const { t, id, folder, said, calls } = await open();
    onTestFinished(async () => void (await root('mv -f /usr/bin/bwrap.off /usr/bin/bwrap')));
    await root(
      'mv /usr/bin/bwrap /usr/bin/bwrap.off; printf "#!/bin/sh\\nexit 1\\n" > /usr/bin/bwrap; chmod 755 /usr/bin/bwrap',
    );
    const state = async () =>
      (await t.client.guardrails.state({})).sandbox.find(({ target }) => target === id);
    expect(await state()).toMatchObject({ status: 'active' });
    const first = await said(['echo x > two']);
    expect(calls(first.runId)).toMatchObject([{ error_code: 'guardrail.denied' }]);
    expect(await state()).toMatchObject({
      status: 'unavailable',
      reasonKey: 'guardrails.sandbox.reason.start_failed',
    });
    // The next one is not even tried.
    const second = await said(['echo x > two']);
    expect(calls(second.runId)).toMatchObject([{ status: 'denied' }]);
    await t.client.guardrails.setAllowUnsandboxed({ hostId: id, value: true, acknowledge: true });
    const third = await said(['echo x > two']);
    expect(calls(third.runId)).toMatchObject([{ status: 'done' }]);
    expect(await as(`cat ${folder}/two`)).toBe('x\n');
  });

  it('L24b AC 21: a host without bubblewrap says so, and its commands have no sandbox', async () => {
    onTestFinished(async () => void (await root('mv -f /usr/bin/bwrap.off /usr/bin/bwrap')));
    await root('mv /usr/bin/bwrap /usr/bin/bwrap.off');
    const { t, id, sandbox, send, session } = await open();
    expect(await sandbox()).toEqual({
      mechanism: null,
      relay: true,
      reasonKey: 'guardrails.sandbox.reason.bwrap_missing',
    });
    await t.client.guardrails.setAllowUnsandboxed({ hostId: id, value: true, acknowledge: true });
    await t.load([shell('echo one'), shell('echo two'), done]);
    const conversation = await session();
    // Full access would ask for neither of them (L09 R5841).
    await t.client.conversations.update({ id: conversation, permissionMode: 'auto-edit' });
    const { runId } = await send(conversation, 'Say both');
    const answers = async (reason: string, answer: 'allow-once' | 'deny') => {
      const asked = "select id, reason_codes, details from approvals where state = 'pending'";
      const card = () => {
        t.clock.advance(0);
        return t.db.prepare(asked).get();
      };
      await expect.poll(card, POLL).toMatchObject({
        reason_codes: JSON.stringify([reason]),
        details: expect.stringContaining('approval.flag.noSandbox') as string,
      });
      const { items } = await t.client.approvals.list({ state: 'pending' });
      await t.client.approvals.answer({ approvalId: items[0]?.id ?? '', answer });
    };
    await answers('mode_auto-edit', 'allow-once');
    // What a command without a sandbox says is not to be trusted.
    await answers('tainted_sensitive', 'deny');
    await t.waitForRun(runId);
  });
});

describeSsh('a host that lets no socket be forwarded', () => {
  let container: SshContainer;
  beforeAll(async () => {
    container = await startSshContainer({
      image: await buildImage('host'),
      sshd: ['AllowStreamLocalForwarding no'],
      sandbox: true,
    });
  }, 600_000);
  afterAll(() => container?.close());
  const agentWithHost = onContainer(() => container);

  it('L24b AC 66: reports no way to the proxy, and asks about the network of the whole host', async () => {
    const resourcesDir = resourcesWithHelpers('linux-x64');
    const { t, id, folder, send, session } = await agentWithHost({ accepted: false, resourcesDir });
    expect((await t.client.hosts.get({ id })).capabilities?.sandbox).toEqual({
      mechanism: 'bwrap',
      relay: false,
    });
    await container.put('dev', `${folder}/fetch.sh`, '#!/bin/sh\nsocat - TCP:192.0.2.1:80', '700');
    await t.load([shell('./fetch.sh'), done]);
    const { runId } = await send(await session(), 'Fetch it');
    await expect
      .poll(() => {
        t.clock.advance(0);
        return t.db.prepare('select id, kind, reason_codes from approvals').get();
      }, POLL)
      .toMatchObject({ kind: 'egress', reason_codes: '["host_network"]' });
    const { items } = await t.client.approvals.list({ kind: 'egress' });
    await t.client.approvals.answer({ approvalId: items[0]?.id ?? '', answer: 'deny' });
    await t.waitForRun(runId);
  });
});
