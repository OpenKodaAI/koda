import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';
import { KodaError } from '../../kernel';
import type { ConnectionTransport } from '../../provider-net';
import type { ManagedRuntimePin } from '../runtime-pins';

async function request(
  transport: ConnectionTransport,
  url: string,
  maxBytes: number,
  signal: AbortSignal,
) {
  const origins = [new URL(url).origin];
  if (origins[0] === 'https://github.com')
    origins.push('https://release-assets.githubusercontent.com');
  for (let step = 0; step < 3; step++) {
    const dest = new URL(url);
    if (
      !origins.includes(dest.origin) ||
      dest.protocol !== 'https:' ||
      dest.username ||
      dest.password
    )
      break;
    const result = await transport.send(
      new Request(dest, { signal, redirect: 'manual', credentials: 'omit' }),
      { kind: 'runtime', origins, maxBytes },
    );
    if (result.status === 200 && result.body) return result.body;
    await result.body?.cancel();
    const location = result.headers.get('location');
    if (!location || ![301, 302, 303, 307, 308].includes(result.status)) break;
    url = new URL(location, dest).href;
  }
  throw new KodaError('mcp.runtime_download_failed');
}
async function transfer(
  transport: ConnectionTransport,
  url: string,
  pin: ManagedRuntimePin,
  path: string,
  signal: AbortSignal,
) {
  const body = await request(transport, url, pin.bytes, signal);
  const file = await open(path, 'w', 0o600);
  const hash = createHash('sha256');
  let bytes = 0;
  try {
    for await (const chunk of body) {
      bytes += chunk.byteLength;
      if (bytes > pin.bytes) throw new KodaError('mcp.runtime_verify_failed');
      hash.update(chunk);
      await file.writeFile(chunk);
    }
  } finally {
    await file.close();
  }
  if (bytes !== pin.bytes || hash.digest('hex') !== pin.sha256)
    throw new KodaError('mcp.runtime_verify_failed');
}
export async function download(
  transport: ConnectionTransport,
  pin: ManagedRuntimePin,
  path: string,
  signal: AbortSignal,
) {
  for (const source of [pin.url, pin.mirrorUrl]) {
    if (!source) break;
    try {
      return await transfer(transport, source, pin, path, signal);
    } catch (e) {
      if (signal.aborted) throw new KodaError('rpc.cancelled');
      if (e instanceof KodaError && e.code === 'mcp.runtime_verify_failed') throw e;
    }
  }
  throw new KodaError('mcp.runtime_download_failed');
}
