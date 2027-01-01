import * as z from 'zod';
import type { McpPeer } from '../ports';
import { KodaError } from '../../kernel';
import type { SecretRedactor } from '../../secrets';
import type { Request } from '../protocol/requests';

const identity = z.record(z.string(), z.json());
const maxBytes = 256 * 1024;
const timeout = 15_000;
function invalid(): never {
  throw new KodaError('integrations.account_mismatch');
}
function object(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return invalid();
  }
}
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
    invalid();
  const first = result.content[0];
  const value =
    result.structuredContent ??
    (result.content.length === 1 && first?.type === 'text' ? object(first.text) : undefined);
  const parsed = identity.safeParse(value);
  return parsed.success ? parsed.data : invalid();
}
