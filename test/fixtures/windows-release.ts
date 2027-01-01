import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startTlsUpstream, TEST_TLS } from '../fake-provider-http/tunnel';
import { powershell } from '../fake-windows/runner';

/**
 * The place of a release for a real Windows host: a server of this computer, whose certificate and
 * name the whole runner knows for as long as `work` takes. That changes the computer, so it happens
 * on the runner of `ssh-windows` alone, which is thrown away afterwards.
 */
export async function withWindowsRelease<T>(
  archive: () => Buffer,
  work: (url: string, asked: () => number) => Promise<T>,
): Promise<T> {
  if (!process.env.KODA_SSH_WINDOWS || process.env.CI !== 'true' || process.platform !== 'win32')
    throw new Error('Only the runner of the job `ssh-windows` may be changed like this.');
  const names = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32\\drivers\\etc\\hosts');
  const before = readFileSync(names);
  const folder = mkdtempSync(join(tmpdir(), 'koda-ca-'));
  const cert = join(folder, 'release.cer');
  const store = 'Cert:\\LocalMachine\\Root';
  let print = '';
  const server = await startTlsUpstream((_, response) => response.writeHead(200).end(archive()));
  try {
    writeFileSync(cert, TEST_TLS.cert);
    print = powershell(
      `(Import-Certificate -FilePath '${cert}' -CertStoreLocation ${store}).Thumbprint`,
    ).trim();
    writeFileSync(
      names,
      `${before.toString('latin1')}\r\n127.0.0.1 ${TEST_TLS.host}\r\n`,
      'latin1',
    );
    return await work(
      `https://${TEST_TLS.host}:${String(server.port)}/koda-core.zip`,
      () => server.requests.length,
    );
  } finally {
    writeFileSync(names, before);
    if (/^[0-9A-F]{40}$/.test(print)) powershell(`Remove-Item '${store}\\${print}'`);
    await server.close();
    rmSync(folder, { recursive: true, force: true });
  }
}
