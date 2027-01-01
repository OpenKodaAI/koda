import type { ChildEnvPolicy } from './ports';

/**
 * Test stand-ins for the ports this module consumes (team brief: a port another package
 * implements is faked in the consuming module's `testing.ts`). Not exported from `index.ts`.
 */

/** Secrets' allow-list, reduced to the names these tests pass. */
export function fakeEnvPolicy(
  allowed: readonly string[] = ['PATH', 'HOME', 'LANG', 'TMPDIR'],
): ChildEnvPolicy {
  return { isAllowedName: (name) => allowed.includes(name) };
}

/** Collects a stream's text until it ends. */
export async function readAll(stream: NodeJS.ReadableStream | null): Promise<string> {
  if (!stream) return '';
  let out = '';
  for await (const chunk of stream) out += String(chunk);
  return out;
}

/** Resolves with the first line a stream prints. */
export function firstLine(stream: NodeJS.ReadableStream | null): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!stream) return reject(new Error('no stream'));
    let buffer = '';
    const onData = (chunk: Buffer | string) => {
      buffer += String(chunk);
      const at = buffer.indexOf('\n');
      if (at >= 0) {
        stream.removeListener('data', onData);
        resolve(buffer.slice(0, at).trim());
      }
    };
    stream.on('data', onData);
    stream.once('end', () => reject(new Error(`stream ended before a line: ${buffer}`)));
  });
}
