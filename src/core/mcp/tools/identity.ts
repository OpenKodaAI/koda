import * as z from 'zod';
import type { McpPeer } from '../ports';
import type { SecretRedactor } from '../../secrets';
import type { Request } from '../protocol/requests';

const identity = z.record(z.string(), z.json());
const maxBytes = 256 * 1024;
const timeout = 15_000;
function object(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
/**
 * Asks the server who the account is. An error of the tool or an answer that cannot be read says
 * nothing about the person, so it is no identity. It is not the identity of somebody else either.
 */
export async function probeIdentity(
  request: Request,
  peer: McpPeer,
  signal: AbortSignal,
  name: string,
  redactor: Pick<SecretRedactor, 'containsSecret'>,
) {
  const result = await request(
    peer.client,
    (client, active) => client.callTool({ name, arguments: {} }, { signal: active, timeout }),
    { signal, timeout },
  );
  const encoded = JSON.stringify(result);
  if (result.isError || Buffer.byteLength(encoded) > maxBytes || redactor.containsSecret(encoded))
    return;
  const first = result.content[0];
  const value =
    result.structuredContent ??
    (result.content.length === 1 && first?.type === 'text' ? object(first.text) : undefined);
  return identity.safeParse(value).data;
}
