import { readFileSync } from 'node:fs';
import ssh2 from 'ssh2';
import { expect, it, onTestFinished } from 'vitest';
import { fingerprintOf } from '../fake-ssh';
import { windowsHost } from '.';

it('L28 §5.3: the OpenSSH Server of the runner signs the test user in to the chosen shell', async () => {
  const host = windowsHost();
  const client = new ssh2.Client();
  onTestFinished(() => void client.end());
  let seen = '';
  await new Promise<void>((resolve, reject) => {
    client.on('ready', resolve).on('error', reject);
    client.connect({
      host: host.host,
      port: host.port,
      username: host.user,
      privateKey: readFileSync(host.key),
      hostVerifier: (key: Buffer) => {
        seen = fingerprintOf(key);
        return true;
      },
    });
  });
  expect(seen).toMatch(/^SHA256:/);
  const out = await new Promise<string>((resolve, reject) =>
    client.exec('$PSVersionTable.PSEdition; whoami', (error, channel) => {
      if (error) return reject(error);
      let text = '';
      channel.on('data', (chunk: Buffer) => (text += chunk.toString()));
      channel.on('close', () => resolve(text));
    }),
  );
  const [edition, user] = out.trim().split(/\r?\n/);
  expect(edition).toBe(host.shell === 'pwsh' ? 'Core' : 'Desktop');
  expect(user).toMatch(/\\kodatest$/i);
});
