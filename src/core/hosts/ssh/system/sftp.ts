import { randomBytes } from 'node:crypto';
import { Duplex } from 'node:stream';
import ssh2 from 'ssh2';
import type { ServerChannel } from 'ssh2';
import { KodaError } from '../../../kernel';
import type { SpawnedProcess } from '../../../processes';
import { openSftp } from '../built-in';
import type { SftpSession } from '../carrier';

/** One end of a pipe in memory. Bytes arrive after the call that wrote them: the library needs that. */
class End extends Duplex {
  other: End | undefined;
  private more: (() => void) | undefined;
  override _read(): void {
    const { more } = this;
    this.more = undefined;
    more?.();
  }
  override _write(chunk: Buffer, _encoding: BufferEncoding, done: () => void): void {
    process.nextTick(() => {
      const { other } = this;
      if (!other || other.destroyed || other.push(chunk)) done();
      else other.more = done;
    });
  }
  override _final(done: () => void): void {
    process.nextTick(() => {
      if (!this.other?.destroyed) this.other?.push(null);
      done();
    });
  }
}

/**
 * A key for one connection in memory. The library drops a zero at the start of a public key, so one
 * pair in 256 cannot be read again (R5358).
 */
function connectionKey() {
  for (;;) {
    const { private: secret, public: open } = ssh2.utils.generateKeyPairSync('ed25519');
    const own = ssh2.utils.parseKey(open);
    if (!(own instanceof Error)) return { secret, own };
  }
}

/**
 * The file transfer of `ssh2` over the pipes of `ssh -s sftp` (L24b §5.2). The library speaks it
 * only inside a connection of its own, so both ends of one stand here, in memory.
 */
export async function sftpOver(child: SpawnedProcess, ended: () => void): Promise<SftpSession> {
  const { stdin, stdout } = child;
  if (!stdin || !stdout) throw new KodaError('host.offline');
  const { secret, own } = connectionKey();
  const password = randomBytes(24).toString('base64');
  const near = new End();
  const far = new End();
  near.other = far;
  far.other = near;
  const server = new ssh2.Server({ hostKeys: [secret] }, (peer) => {
    peer.on('error', () => undefined);
    peer.on('authentication', (login) =>
      login.method === 'password' && login.password === password ? login.accept() : login.reject(),
    );
    peer.on('session', (accept) =>
      accept().on('subsystem', (take: () => ServerChannel) => {
        const channel = take();
        channel.on('error', () => undefined);
        stdin.on('error', () => undefined);
        channel.pipe(stdin);
        stdout.pipe(channel);
      }),
    );
  });
  server.injectSocket(far as unknown as Parameters<typeof server.injectSocket>[0]);
  const client = new ssh2.Client();
  let open = true;
  let over = false;
  const end = () => {
    if (over) return;
    over = true;
    open = false;
    client.end();
    near.destroy();
    far.destroy();
    child.kill();
  };
  void child.exited.then(end);
  try {
    await new Promise<void>((resolve, reject) => {
      client.once('ready', resolve);
      client.on('error', reject);
      client.once('close', () => reject(new KodaError('host.offline')));
      client.connect({
        sock: near,
        username: 'koda',
        password,
        keepaliveInterval: 0,
        readyTimeout: 0,
        hostVerifier: (key: Buffer) => key.equals(own.getPublicSSH()),
      });
    });
    return await openSftp({ client, isOpen: () => open }, () => {
      end();
      ended();
    });
  } catch (error) {
    end();
    throw error;
  }
}
