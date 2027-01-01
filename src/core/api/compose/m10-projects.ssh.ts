import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it, onTestFinished, vi } from 'vitest';
import { makeCanary } from '../../../../test/canaries';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { startFakeAgent } from '../../../../test/fake-ssh';
import {
  buildImage,
  describeSsh,
  startSshContainer,
  type SshContainer,
} from '../../../../test/ssh-container';
import { realClock } from '../../kernel';
import { tempDir } from '../../kernel/testing';
import { tokenAccount } from './m5-grants-fixture';
import { done, shell, withHostAgent } from './m10-host-agent-fixture';
import { POLL } from './m4-fixture';
import { vendorDesktop } from './m7-events-fixture';
import { key } from './m10-projects-fixture';

/** The remotes of a project on a host behind OpenSSH: one over HTTPS, and one over SSH. */

const ADDRESS = '93.184.216.34';
const HOME = '/home/dev';

/**
 * GitHub on a computer without a network. The Git that Koda starts for a transfer gets a network of
 * its own, in which the address that Koda pinned is this server. Git, its TLS and the program that
 * gives the credential are the real ones.
 */
const GIT = `#!/bin/sh
case " $* " in
  *' credential.helper=/'*) ;;
  *) exec /usr/bin/git "$@" ;;
esac
printf '%s\\n' "$*" >> /forge/argv
exec unshare --user --map-root-user --net /forge/network "$@"
`;
const NETWORK = `#!/bin/sh
ip link set lo up && ip addr add ${ADDRESS}/32 dev lo || exit 9
socat "OPENSSL-LISTEN:443,bind=${ADDRESS},fork,reuseaddr,cert=/forge/cert.pem,key=/forge/key.pem,verify=0" EXEC:/forge/answer 2>> /forge/errors &
server=$!
until ss -ltn | grep -q ':443 '; do sleep 0.05; done
[ ! -x /forge/during ] || /forge/during "$@" > /forge/seen 2>&1
/usr/bin/git "$@"
end=$?
kill "$server"
exit $end
`;
const ANSWER = `#!/usr/bin/perl
use strict; use IPC::Open2; use MIME::Base64;
$| = 1; binmode STDIN; binmode STDOUT;
my ($method, $uri) = split / /, scalar <STDIN>;
my %h;
while (my $line = <STDIN>) { $line =~ s/\\r?\\n$//; last if $line eq ''; my ($k, $v) = split /: */, $line, 2; $h{lc $k} = $v; }
my ($path, $query) = split /\\?/, $uri, 2;
open my $want, '<', '/forge/token' or die; my $token = <$want>; chomp $token;
my ($user, $given) = split /:/, decode_base64(($h{authorization} // '') =~ s/^Basic //r), 2;
my $ok = defined $given && $given eq $token;
open my $log, '>>', '/forge/requests' or die;
print $log "$method $path ", (defined $given ? ($ok ? "as $user" : 'refused') : 'nobody'), "\\n"; close $log;
if (!$ok) { print "HTTP/1.1 401 Unauthorized\\r\\nWWW-Authenticate: Basic realm=\\"GitHub\\"\\r\\nContent-Length: 0\\r\\nConnection: close\\r\\n\\r\\n"; exit; }
my $body = ''; read STDIN, $body, $h{'content-length'} if $h{'content-length'};
%ENV = (PATH => $ENV{PATH}, GIT_PROJECT_ROOT => '/forge/repos', GIT_HTTP_EXPORT_ALL => 1, REMOTE_USER => $user,
  GIT_CONFIG_COUNT => 1, GIT_CONFIG_KEY_0 => 'safe.directory', GIT_CONFIG_VALUE_0 => '*',
  REQUEST_METHOD => $method, PATH_INFO => $path, QUERY_STRING => $query // '', CONTENT_TYPE => $h{'content-type'} // '',
  CONTENT_LENGTH => length $body, HTTP_CONTENT_ENCODING => $h{'content-encoding'} // '', GIT_PROTOCOL => $h{'git-protocol'} // '');
my $pid = open2(my $out, my $in, '/usr/bin/git', 'http-backend');
binmode $in; binmode $out; print $in $body; close $in;
local $/; my $all = <$out>; waitpid $pid, 0;
my $status = $all =~ s/^Status: (.*?)\\r?\\n//m ? $1 : '200 OK';
print "HTTP/1.1 $status\\r\\nConnection: close\\r\\n$all";
`;

const gitHub = (token: string) => ({
  'api.github.com': (request: { headers: Headers }, { pathname }: URL) => {
    if (!request.headers.get('authorization')?.endsWith(token))
      return new Response(null, { status: 401 });
    if (pathname === '/user/emails') return Response.json([]);
    return Response.json(
      { id: 7, login: 'ada', name: 'Ada', email: null },
      { headers: { 'x-oauth-scopes': 'repo, workflow' } },
    );
  },
});

describeSsh('the remotes of a project behind OpenSSH', () => {
  let container: SshContainer;
  beforeAll(async () => {
    container = await startSshContainer({ image: await buildImage('host'), sandbox: true });
    await container.run(['install', '-d', '-o', 'dev', '-g', 'dev', '/forge']);
    const program = (path: string, text: string) =>
      container.run(['sh', '-c', 'cat > "$1" && chmod 755 "$1"', 'put', path], { input: text });
    await program('/usr/local/bin/git', GIT);
    await program('/forge/network', NETWORK);
    await program('/forge/answer', ANSWER);
    // The host trusts the authority of this forge, as a company adds its own.
    const { path, cleanup } = tempDir('koda-forge-');
    const [keyFile, certFile] = [join(path, 'key.pem'), join(path, 'cert.pem')];
    execFileSync(
      'openssl',
      [
        ...['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes'],
        ...['-days', '2', '-subj', '/CN=github.com', '-addext', 'subjectAltName=DNS:github.com'],
        ...['-keyout', keyFile, '-out', certFile],
      ],
      { stdio: 'ignore' },
    );
    const [secret, cert] = [readFileSync(keyFile, 'utf8'), readFileSync(certFile, 'utf8')];
    cleanup();
    await container.put('dev', '/forge/key.pem', secret);
    await container.put('dev', '/forge/cert.pem', cert);
    await container.run(['mkdir', '-p', '/etc/ssl/certs']);
    await program('/etc/ssl/certs/ca-certificates.crt', cert);
  }, 600_000);
  afterAll(() => container?.close());

  const as = (script: string) => container.run(['sh', '-c', script], { user: 'dev' });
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
  );

  /** A trusted project of the host with this remote. */
  async function open(name: string, url: string, token = makeCanary()) {
    const root = `${HOME}/work/${name}`;
    await as(`rm -rf /forge/repos/ada/${name}.git ${root} /forge/argv /forge/requests /forge/seen /forge/during
mkdir -p /forge/repos/ada ${root} && cd ${root} && /usr/bin/git init -q -b main &&
git config --global user.name Ada && git config --global user.email ada@example.invalid &&
echo one > one.txt && git add -A && git commit -q -m first &&
git clone -q --bare . /forge/repos/ada/${name}.git && git -C /forge/repos/ada/${name}.git config http.receivepack true &&
git remote add origin '${url}' && git config branch.main.remote origin && git config branch.main.merge refs/heads/main`);
    await container.put('dev', '/forge/token', `${token}\n`);
    const rigs: Awaited<ReturnType<typeof agentWithHost>>[] = [];
    await vendorDesktop(async () => {
      const made = await agentWithHost({
        outside: () => ({ network: { resolver: () => Promise.resolve([ADDRESS]) } }),
      });
      rigs.push(made);
      return made.t;
    }, gitHub(token));
    const [rig] = rigs;
    if (!rig) throw new Error('no desktop');
    const { t, id } = rig;
    const { code } = t.client;
    const { value: repo } = await code.addProject({ hostId: id, path: root });
    const { preview } = await code.getRepo({ repoId: repo.id, preview: true });
    const { value } = await code.trustProject({
      repoId: repo.id,
      reviewHash: preview?.reviewHash ?? '',
    });
    const worktreeId = value.worktrees.find(({ primary }) => primary)?.id ?? 'wtr_none';
    async function profile() {
      const accountId = await tokenAccount(t, 'github', token);
      const { value: made } = await code.createGitProfile({
        ...{ label: 'Ada', provider: 'github', accountId, signing: { kind: 'none' } },
        ...{ authorName: 'Ada', authorEmail: 'ada@example.invalid' },
      });
      await code.updateProject({ repoId: repo.id, gitProfileId: made.id });
    }
    async function commit() {
      await as(`echo two > ${root}/two.txt`);
      await code.stage({ worktreeId, paths: ['two.txt'] });
      const made = await code.commit({ worktreeId, message: 'second', idempotencyKey: key() });
      return made.value.sha;
    }
    return { ...rig, code, root, token, repoId: repo.id, worktreeId, profile, commit };
  }
  const tip = async (name: string) =>
    (await as(`/usr/bin/git -C /forge/repos/ada/${name}.git rev-parse main`)).trim();

  it('L24b AC 24, L20 AC 35: a push to GitHub from a host asks this computer, and only for github.com', async () => {
    const { code, token, worktreeId, profile, commit } = await open(
      'app',
      'https://github.com/ada/app.git',
    );
    await profile();
    const sha = await commit();
    // While the push runs, another program of the user asks the same helper.
    await container.put(
      'dev',
      '/forge/during',
      `#!/bin/sh
for a; do case $a in credential.helper=/*) helper=\${a#credential.helper=};; esac; done
folder=\${helper%/*}
echo "folder $folder"
stat -c 'mode %a' "$folder"
for host in gitlab.com github.com.example.test api.github.com; do
  printf 'protocol=https\\nhost=%s\\n\\n' $host | "$helper" get | sed 's/^/leaked /'
done
printf 'protocol=http\\nhost=github.com\\n\\n' | "$helper" get | sed 's/^/leaked /'
cat "$folder"/credential | grep -c '${token}'
ps -eo args e | grep -v grep | grep -c '${token.slice(0, 12)}'
echo end
`,
      '700',
    );
    await code.push({ worktreeId, idempotencyKey: key() });
    expect(await tip('app')).toBe(sha);

    const seen = await as('cat /forge/seen');
    expect(seen).toMatch(/^folder \/home\/dev\/\.koda\/n\/[^/]+\/run\/[^/]+\.cred\.d\nmode 700\n/);
    expect(seen).toMatch(/\n0\n0\nend\n$/);
    expect(seen).not.toContain('leaked');
    // Git asks without a name first, and then with the one that the helper gave.
    const requests = (await as('cat /forge/requests')).trim().split('\n');
    expect(requests[0]).toBe('GET /ada/app.git/info/refs nobody');
    expect(requests.slice(1).every((line) => / as \S+$/.test(line))).toBe(true);
    expect(requests.at(-1)).toMatch(/^POST \/ada\/app\.git\/git-receive-pack as /);

    // Nothing of the call is left, and nothing on the host has the token.
    expect(await as('ls -d ~/.koda/n/*/run/*.cred.d 2> /dev/null || :')).toBe('');
    expect(await as(`grep -rl '${token}' ~ /tmp /forge/argv 2> /dev/null || :`)).toBe('');
  });

  it('L24b AC 24, L20 AC 35: a remote of another host is refused before Git starts there', async () => {
    const { code, worktreeId, profile, commit, root, repoId } = await open(
      'other',
      'https://github.com/ada/other.git',
    );
    await profile();
    await commit();
    await as(`git -C ${root} remote set-url origin https://evil.example/ada/other.git`);
    const { preview } = await code.getRepo({ repoId, preview: true });
    await code.trustProject({ repoId, reviewHash: preview?.reviewHash ?? '' });
    await as('rm -f /forge/argv');
    await expect(code.push({ worktreeId, idempotencyKey: key() })).rejects.toMatchObject({
      code: 'git.credential_host_mismatch',
    });
    expect(await as('cat /forge/argv 2> /dev/null || :')).toBe('');
  });

  it('L20 AC 34: a fetch over SSH works with the forwarded agent, and says so without it', async () => {
    const agent = await startFakeAgent([container.key]);
    onTestFinished(() => agent.close());
    vi.stubEnv('SSH_AUTH_SOCK', agent.path);
    onTestFinished(() => void vi.unstubAllEnvs());
    await container.run(['sh', '-c', 'ss -ltn | grep -q :2222 || /usr/sbin/sshd -p 2222']);
    const hostKey = await container.run(['cat', '/etc/ssh/ssh_host_ed25519_key.pub']);
    await container.put('dev', `${HOME}/.ssh/known_hosts`, `[127.0.0.1]:2222 ${hostKey}`);
    const { t, id, code, repoId, root, session, send, results } = await open(
      'fetched',
      'ssh://dev@127.0.0.1:2222/forge/repos/ada/fetched.git',
    );
    const started = realClock.now();
    await expect(code.fetch({ repoId })).rejects.toMatchObject({
      code: 'git.ssh_auth_failed',
      data: { message: { params: { context: 'onHost' } } },
    });
    expect(realClock.now() - started).toBeLessThan(10_000);
    expect(agent.requests.filter(({ kind }) => kind === 'sign')).toEqual([]);

    await t.client.hosts.update({ id, patch: { agentForwarding: true } });
    await expect
      .poll(async () => {
        t.clock.advance(50);
        return (await t.client.hosts.get({ id })).linkState;
      }, POLL)
      .toBe('online');
    await code.fetch({ repoId });
    expect(await as(`git -C ${root} rev-parse origin/main`)).toBe(
      await as(`git -C ${root} rev-parse main`),
    );

    await t.load([shell('echo "socket <$SSH_AUTH_SOCK>"'), done]);
    const { runId } = await send(await session(), 'Look');
    await t.waitForRun(runId);
    expect(await results()).toContain('socket <>');
  });
});
