import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it, onTestFinished } from 'vitest';
import { makeSshKey, type TestKey } from '../../../../test/fake-ssh';
import { localClient } from '../../../../test/fixtures/local-client';
import { hasOpenSsh } from '../../../../test/fixtures/openssh-config';
import {
  buildImage,
  describeSsh,
  startSshContainer,
  type SshContainer,
} from '../../../../test/ssh-container';
import { createProjectGit } from '../../code';
import { migratedTestDb } from '../../db/testing';
import { driverOn, hostRig, systemRig } from '../../hosts/posix/testing';
import { createIdGenerator, realClock, type Clock } from '../../kernel';
import { tempDir } from '../../kernel/testing';
import { workspaceContract, type FixtureFiles } from '../contract';
import { rootsGuard } from '../guard';
import { POSIX_STREAM_SUPERVISOR } from '../streaming/posix';
import { hostWorkspace } from './testing';

/** Work on a host through the user's own `ssh`, which knows a login that Koda does not (AC 61). */

const ids = createIdGenerator(realClock);
const never = new AbortController().signal;
const streamSupervisor = POSIX_STREAM_SUPERVISOR;

async function textOf(output: AsyncIterable<Uint8Array>) {
  const parts = [];
  for await (const chunk of output) parts.push(chunk);
  return Buffer.concat(parts).toString();
}

/** The agent of OpenSSH: its client first tells an agent which host asks, and expects one answer. */
async function startAgent(folder: string, key: TestKey) {
  const path = `${folder}/agent.sock`;
  const agent = spawn('ssh-agent', ['-D', '-a', path], { stdio: 'ignore' });
  onTestFinished(() => void agent.kill());
  await expect.poll(() => existsSync(path)).toBe(true);
  const file = `${folder}/project_key`;
  writeFileSync(file, key.privateKey, { mode: 0o600 });
  execFileSync('ssh-add', ['-q', file], { env: { ...process.env, SSH_AUTH_SOCK: path } });
  return { path };
}

describeSsh("a host through the user's own ssh", () => {
  let container: SshContainer;
  let authority: string;
  const place = tempDir('koda-authority-');
  beforeAll(async () => {
    expect(hasOpenSsh).toBe(true);
    container = await startSshContainer({
      image: await buildImage('host'),
      sshd: ['TrustedUserCAKeys /etc/ssh/authority.pub', 'MaxSessions 2'],
    });
    authority = `${place.path}/authority`;
    execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', authority]);
    const line = readFileSync(`${authority}.pub`, 'utf8');
    await container.run(['sh', '-c', 'cat > /etc/ssh/authority.pub'], { input: line });
    // Nothing but a certificate opens this account.
    await container.run(['rm', '-f', '/home/dev/.ssh/authorized_keys']);
  }, 600_000);
  afterAll(async () => {
    place.cleanup();
    await container?.close();
  });
  const as = (script: string, ...args: string[]) =>
    container.run(['sh', '-c', script, 'sh', ...args], { user: 'dev' });

  /** The file of a person whose company signs keys, with lines that must not reach the host. */
  function person(rig: Pick<ReturnType<typeof systemRig>, 'file' | 'keyPath' | 'pair'>) {
    rig.file('test_key.pub', `${rig.pair.publicKey}\n`);
    const sign = ['-q', '-s', authority, '-I', 'ada', '-n', 'dev', `${rig.keyPath}.pub`];
    execFileSync('ssh-keygen', sign);
    const { host, port } = container.link;
    const knownHosts = rig.file('known_hosts', '# this file is mine\n');
    rig.file(
      'config',
      `Host company
  HostName ${host}
  Port ${port}
  User dev
  IdentityFile ${rig.keyPath}
  CertificateFile ${rig.keyPath}-cert.pub
  UserKnownHostsFile ${knownHosts}

Host *
  ForwardAgent yes
  RemoteCommand echo of-the-file
  RequestTTY yes
`,
    );
    return { knownHosts, alias: { alias: 'company', address: null, username: null } as const };
  }

  async function open(options: Parameters<typeof hostWorkspace>[2] & { agent?: string } = {}) {
    const dir = tempDir('koda-system-');
    const rig = systemRig(dir.path, options.agent ? { SSH_AUTH_SOCK: options.agent } : {});
    const { alias, knownHosts } = person(rig);
    const hostKey = rig.trusted(container.hostFingerprint);
    const values = { ...alias, auth: 'agent', keyPath: null, hostKey } as const;
    const ends: (() => void)[] = [dir.cleanup];
    async function connected(clock: Clock = realClock) {
      const { link, end } = await rig.open(values);
      ends.unshift(end);
      return driverOn(link, { clock, streamSupervisor });
    }
    const driver = await connected();
    const base = `${driver.home}/${ids.ulid()}`;
    const [root, outside, denied] = [`${base}/root`, `${base}/outside`, `${base}/.ssh`];
    await as('mkdir -p "$@"', root, outside, denied);
    const guard = rootsGuard({ readRoots: [], writeRoots: [root], denylist: [denied] });
    const workspace = hostWorkspace(driver, guard, options);
    const end = () => {
      expect(readFileSync(knownHosts, 'utf8')).toBe('# this file is mine\n');
      for (const one of ends.splice(0)) one();
    };
    const opts = (more: object = {}) => ({
      ...{ cwd: root, env: {}, timeoutMs: 0, signal: never },
      ...more,
    });
    return { ...workspace, rig, values, driver, connected, root, outside, denied, end, opts };
  }

  const files: FixtureFiles = {
    mkdir: (path) => as('mkdir -p "$1"', path),
    writeFile: (path, text) =>
      container.run(['sh', '-c', 'cat > "$1"', 'sh', path], { user: 'dev', input: text }),
    readFile: (path) => as('cat "$1"', path),
    readdir: async (path) =>
      (await as('ls -A -- "$1"', path)).split('\n').filter((name) => name !== ''),
    symlink: (target, path) => as('ln -s -- "$1" "$2"', target, path),
    readlink: async (path) => (await as('readlink -- "$1"', path)).trimEnd(),
    link: (from, path) => as('ln -- "$1" "$2"', from, path),
    rm: (path) => as('rm -r -- "$1"', path),
  };
  workspaceContract("L24b AC 61: SshWorkspace over the user's own ssh", async () => {
    const f = await open();
    const { trash } = f.driver;
    const held = async () => Number(await as('ls -d "$1"/*/* 2> /dev/null | wc -l', trash));
    return {
      ...f,
      files,
      trashDir: trash,
      async purge(ms: number) {
        const before = await held();
        await f.connected({ ...realClock, now: () => realClock.now() + ms });
        return before - (await held());
      },
      pass: () => undefined,
      async cleanup() {
        await as('rm -rf "$1"/*', trash);
        f.end();
      },
    };
  });

  it('L24b AC 61: a certificate opens a host only after the choice of the own ssh', async () => {
    const { rig, values, end, ws, opts } = await open();
    onTestFinished(end);
    await expect(rig.open({ ...values, transport: 'ssh2' })).rejects.toMatchObject({
      code: 'host.ssh_config_unsupported',
      messageRef: { params: { directive: 'CertificateFile' } },
    });
    const command = await ws.exec('sh', ['-c', 'echo "ran <$SSH_AUTH_SOCK>"'], opts());
    expect(await textOf(command.output)).toBe('ran <>\n');
  });

  it('L24b AC 61: only a transfer of Git sees the forwarded agent, also over the own ssh', async () => {
    const project = makeSshKey();
    const agent = await startAgent(place.path, project);
    await container.run(['/usr/sbin/sshd', '-p', '2222']);
    const hostKey = await container.run(['cat', '/etc/ssh/ssh_host_ed25519_key.pub']);
    await container.put('dev', '/home/dev/.ssh/known_hosts', `[127.0.0.1]:2222 ${hostKey}`);
    await container.put('other', '/home/other/.ssh/authorized_keys', `${project.publicKey}\n`);
    await container.run(
      [
        'sh',
        '-c',
        `cd && git init -q work && cd work &&
         git -c user.name=o -c user.email=o@example.test commit -q --allow-empty -m first &&
         git clone -q --bare . ../repo.git`,
      ],
      { user: 'other' },
    );
    const { ws, opts, root, end } = await open({ agent: agent.path });
    onTestFinished(end);
    const url = 'ssh://other@127.0.0.1:2222/home/other/repo.git';
    await as('cd "$1" && git init -q && git remote add origin "$2"', root, url);
    let forwarding = false;
    const git = createProjectGit({
      hostId: ws.target.kind === 'host' ? ws.target.hostId : '',
      workspace: ws,
      forwardAgent: () => forwarding,
      env: { SSH_AUTH_SOCK: agent.path },
      authorize: () => Promise.reject(new Error('no account')),
    });
    const fetch = () =>
      git.run({
        cwd: root,
        argv: ['fetch', '--no-recurse-submodules', '--end-of-options', 'origin'],
        transfer: { direction: 'fetch', remote: 'origin' },
        signal: AbortSignal.timeout(20_000),
      });
    await expect(fetch()).rejects.toMatchObject({ code: 'git.ssh_auth_failed' });
    forwarding = true;
    await fetch();
    expect(await as('cd "$1" && git log --format=%s --all', root)).toBe('first\n');
    for (const owner of ['tool', 'terminal', 'mcp'] as const) {
      const command = await ws.exec('sh', ['-c', 'echo "<$SSH_AUTH_SOCK>"'], opts({ owner }));
      expect(await textOf(command.output)).toBe('<>\n');
    }
  });

  // Last: the host has another key afterwards.
  it('L24b AC 61: a changed key ends the master and blocks the host', async () => {
    const t = migratedTestDb();
    const local = localClient({}, t.dir);
    const rig = hostRig(t, local);
    onTestFinished(() => {
      rig.links.stop();
      t.close();
    });
    const { alias, knownHosts } = person(rig);
    const id = rig.add('box', {
      ...{ ssh_config_alias: alias.alias, address: null, username: null },
      ...{ auth: 'agent', key_path: null, transport: 'system-ssh' },
    });
    rig.trust(id, { hostKey: { ...rig.pair, fingerprint: container.hostFingerprint } });
    const link = await rig.links.need(id);
    expect(link.server).toMatch(/^OpenSSH_/);
    expect(rig.links.status(id).state).toBe('online');

    await container.run([
      ...['sh', '-c'],
      'cd /etc/ssh && rm ssh_host_ed25519_key* && ssh-keygen -q -t ed25519 -N "" -f ssh_host_ed25519_key',
    ]);
    container.link.cut({ refuse: false });
    await link.lost;
    await expect(rig.links.need(id)).rejects.toMatchObject({ code: 'host.key_mismatch' });
    expect(rig.links.status(id).state).toBe('blocked');
    await expect.poll(local.running).toBe(0);
    expect(readFileSync(knownHosts, 'utf8')).toBe('# this file is mine\n');
  });
});
