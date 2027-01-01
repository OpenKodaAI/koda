import type { KodaClient } from '@koda/contracts/rpc';
import { CONTRACT_VERSION } from '@koda/contracts/version';

export async function head(client: KodaClient): Promise<number> {
  const hello = await client.system.hello({
    contractVersion: CONTRACT_VERSION,
    client: { kind: 'dev', version: '1' },
  });
  return hello.changeSeqHead;
}

/** Feed items `(topic, entityId)` written after `after`, read until the head. */
export async function feedSince(
  client: KodaClient,
  after: number,
): Promise<[string, string | null][]> {
  const end = await head(client);
  const out: [string, string | null][] = [];
  if (end <= after) return out;
  const feed = await client.feed.changes({ after, streamId: `behaviour-${after}-${end}` });
  for (let cursor = after; cursor < end;) {
    const next = await feed.next();
    if (next.done || next.value.type !== 'items') break;
    for (const item of next.value.items) out.push([item.topic, item.entityId]);
    cursor = next.value.cursor;
  }
  await feed.return(undefined);
  return out;
}
