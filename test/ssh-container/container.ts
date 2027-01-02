import { Duplex } from 'node:stream';
import { makeSshKey, startLink, type Link, type TestKey } from '../fake-ssh';
import { docker, dockerOk, dockerPipe, type DockerResult } from './docker';

/**
 * One container without a network. A listener on 127.0.0.1 carries each connection in through
 * `docker exec`, where `sshd -i` answers it, so no port is open and no test leaves this computer.
 */

export type ContainerUser = 'dev' | 'bash' | 'fish' | 'csh' | 'other';

export interface SshContainer {
  id: string;
  link: Link;
  /** Signs in as every user. */
  key: TestKey;
  /** The host key as `ssh-keygen -l` prints it. */
  hostFingerprint: string;
  /** Runs a command inside, without SSH. */
  exec(command: readonly string[], options?: ExecOptions): Promise<DockerResult>;
  /** Like `exec`, and an exit other than 0 is an error. */
  run(command: readonly string[], options?: ExecOptions): Promise<string>;
  /** Writes a file for a user, with the folders before it. */
  put(user: ContainerUser, path: string, content: string | Buffer, mode?: string): Promise<void>;
  /** Stops everything inside and starts it again. The files stay. */
  restart(): Promise<void>;
  close(): Promise<void>;
}

export interface ExecOptions {
  user?: ContainerUser | 'root';
  input?: string | Buffer;
}

export interface SshContainerOptions {
  image: string;
  /** Settings of `sshd_config` that win over the file, such as `MaxSessions 2`. */
  sshd?: readonly string[];
  /** Lets `bwrap` make its namespaces, as on a normal computer. */
  sandbox?: boolean;
  /** Runs an init. It needs `--privileged`, so only the hosted runner does it (R4488): see `privileged`. */
  init?: boolean;
  /** Folders that hold no programs, as `noexec` mounts. */
  noexec?: readonly string[];
  /** Folders on a disk of 1 MiB. */
  small?: readonly string[];
}

const USERS: readonly ContainerUser[] = ['dev', 'bash', 'fish', 'csh', 'other'];

export async function startSshContainer(options: SshContainerOptions): Promise<SshContainer> {
  const key = makeSshKey();
  const id = (
    await dockerOk([
      'run',
      '--detach',
      '--network=none',
      '--label=koda-test',
      ...(options.init ? ['--privileged', '--cgroupns=private'] : []),
      ...(options.sandbox && !options.init
        ? [
            '--security-opt=seccomp=unconfined',
            '--security-opt=apparmor=unconfined',
            '--security-opt=systempaths=unconfined',
          ]
        : []),
      ...(options.noexec ?? []).map((path) => `--tmpfs=${path}:rw,noexec,mode=1777`),
      ...(options.small ?? []).map((path) => `--tmpfs=${path}:rw,exec,size=1m,mode=1777`),
      ...(options.init ? [] : ['--init']),
      options.image,
    ])
  ).trim();

  const args = ({ user = 'root', input }: ExecOptions = {}) => [
    'exec',
    ...(input === undefined ? [] : ['--interactive']),
    `--user=${user}`,
    // `docker exec` keeps the folder of the image, which other users may not read.
    '--workdir=/',
    id,
  ];
  const exec: SshContainer['exec'] = (command, how) =>
    docker([...args(how), ...command], how?.input);
  const run: SshContainer['run'] = (command, how) =>
    dockerOk([...args(how), ...command], how?.input);
  const put: SshContainer['put'] = async (user, path, content, mode = '600') => {
    const script = 'umask 077; mkdir -p "$(dirname "$1")" && cat > "$1" && chmod "$2" "$1"';
    await run(['sh', '-c', script, 'put', path, mode], { user, input: content });
  };

  const settings = (options.sshd ?? []).flatMap((line) => ['-o', line]);
  const link = await startLink(() => {
    // An init mounts an empty `/run` at each start, and sshd wants its folder there.
    const sshd = ['sh', '-c', 'mkdir -p /run/sshd && exec /usr/sbin/sshd -i "$@"', 'sshd'];
    const child = dockerPipe([...args({ input: '' }), ...sshd, ...settings]);
    const { stdin, stdout } = child;
    if (!stdin || !stdout) throw new Error('docker has no pipes');
    // Node takes a pair of its own streams here; the types name the pair of web streams only.
    const pair: unknown = { readable: stdout, writable: stdin };
    const stream = Duplex.from(pair as Iterable<Buffer>);
    stream.on('close', () => child.kill());
    return stream;
  });

  try {
    await run([
      'ssh-keygen',
      '-q',
      '-t',
      'ed25519',
      '-N',
      '',
      '-f',
      '/etc/ssh/ssh_host_ed25519_key',
    ]);
    for (const user of USERS)
      await put(user, `/home/${user}/.ssh/authorized_keys`, `${key.publicKey}\n`);
    const line = await run(['ssh-keygen', '-l', '-f', '/etc/ssh/ssh_host_ed25519_key.pub']);
    return {
      id,
      link,
      key,
      hostFingerprint: line.split(' ')[1] ?? '',
      exec,
      run,
      put,
      async restart() {
        link.cut();
        // Not `docker restart`: it keeps the disk mounted, and systemd leaves it read-only when it ends.
        await dockerOk(['stop', '--time=2', id]);
        await dockerOk(['start', id]);
        link.restore();
      },
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }

  async function close(): Promise<void> {
    await link.close();
    await docker(['rm', '--force', '--volumes', id]);
  }
}
