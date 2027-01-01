import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import ssh2 from 'ssh2';
import { KodaError } from '../../src/core/kernel';
import type { InstallHost } from '../../src/core/hosts/install/ports';
import type { ContainerUser, SshContainer } from '../ssh-container';

/** One signed-in connection of `ssh2` to the container, with what the installer needs of it. */
export interface SshHost extends InstallHost {
  end(): void;
}

export async function sshHost(
  container: SshContainer,
  user: ContainerUser,
  namespace: string,
): Promise<SshHost> {
  const client = new ssh2.Client();
  await new Promise<void>((resolve, reject) => {
    client.on('ready', resolve).on('error', reject);
    client.connect({
      host: container.link.host,
      port: container.link.port,
      username: user,
      privateKey: container.key.privateKey,
    });
  });
  const sftp = () =>
    new Promise<ssh2.SFTPWrapper>((resolve, reject) =>
      client.sftp((error, session) => (error ? reject(error) : resolve(session))),
    );
  return {
    target: 'linux-x64',
    namespace,
    script: (text) =>
      new Promise((resolve, reject) =>
        // The fixed command of L24b §5.5: the login shell of the user reads these words only.
        client.exec('/bin/sh -s', (error, channel) => {
          if (error) return reject(error);
          let [stdout, stderr] = ['', ''];
          let code: number | null = null;
          channel.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
          channel.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
          channel.on('exit', (value: number | null) => (code = value));
          channel.on('close', () => {
            if (code === null) reject(new KodaError('host.offline'));
            else resolve({ code, stdout, stderr });
          });
          channel.end(text);
        }),
      ),
    async upload(path: string, body: Readable, { mode, signal }) {
      const session = await sftp();
      try {
        await pipeline(body, session.createWriteStream(path, { flags: 'wx', mode }), { signal });
      } finally {
        session.end();
      }
    },
    end: () => void client.end(),
  };
}
