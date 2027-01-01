import type { Readable } from 'node:stream';
import { verifyMinisign } from '../../kernel';
import type { HostBuilds } from './ports';

const SUMS_BYTES = 64 * 1_024;
const SIGNATURE_BYTES = 4_096;

/**
 * The signed track (L24b §5.13, L29 §5.4): the list of the release is signed by the key of the
 * manifest, and it names the bundle with the hash that the manifest pins. Both files lie next to the
 * bundle.
 */
export async function checkRelease(
  builds: HostBuilds,
  bundle: { url: string; sha256: string },
  signal: AbortSignal,
): Promise<boolean> {
  const read = async (name: string, most: number) =>
    text(await builds.download(new URL(name, bundle.url).href, most, signal), most);
  const sums = await read('SHA256SUMS-core', SUMS_BYTES);
  const signature = await read('SHA256SUMS-core.minisig', SIGNATURE_BYTES);
  if (!sums || !signature) return false;
  if (!verifyMinisign(sums, signature.toString('utf8'), builds.releasePublicKey ?? ''))
    return false;
  const name = new URL(bundle.url).pathname.split('/').at(-1) ?? '';
  return sums.toString('utf8').split('\n').includes(`${bundle.sha256}  ${name}`);
}

async function text(body: Readable, most: number): Promise<Buffer | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of body as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > most) return undefined;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
