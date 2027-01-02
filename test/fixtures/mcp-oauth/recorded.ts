import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as z from 'zod';

/**
 * What the vendors publish without an account, read on 2027-01-02 with plain GET requests: the
 * answer of each MCP endpoint and its metadata documents, cut to the fields that an OAuth client
 * reads. A number is the HTTP status of a document that is not there.
 */
const schema = z.record(
  z.string(),
  z.object({
    url: z.string(),
    status: z.number(),
    challenge: z.string().nullable(),
    documents: z.record(z.string(), z.union([z.number(), z.record(z.string(), z.json())])),
  }),
);
export const recorded = schema.parse(
  JSON.parse(readFileSync(join(import.meta.dirname, 'recorded.json'), 'utf8')),
);

export function vendor(id: string) {
  const found = recorded[id];
  if (!found) throw new Error('no recording of ' + id);
  return found;
}
/** An endpoint and the metadata of one vendor, answering as it did when it was recorded. */
export function vendorIo(id: string) {
  const { url, status, challenge, documents } = vendor(id);
  return {
    check: async () => {},
    send: async (request: Request) => {
      if (request.url === new URL(url).href)
        return new Response(null, {
          status,
          ...(challenge ? { headers: { 'WWW-Authenticate': challenge } } : {}),
        });
      const document = documents[request.url];
      if (document === undefined || typeof document === 'number')
        return new Response(null, { status: document ?? 404 });
      return Response.json(document);
    },
  };
}
