import { PROTOCOL_VERSION_META_KEY } from '@modelcontextprotocol/server';
import * as z from 'zod';

export const args = z.record(z.string(), z.unknown());

/** Every method passes: a request that the bridge does not serve gets its own error (R5851). */
export const rpcSchema = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.string().max(128), z.int()]).optional(),
  method: z.string().regex(/^[A-Za-z][A-Za-z_/]{0,127}$/),
  params: args.optional(),
});
type Rpc = z.output<typeof rpcSchema>;

const callId = z.string().min(1).max(128);
const Meta = z.object({
  _meta: z.object({
    callId: callId.optional().catch(undefined),
    'claudecode/toolUseId': callId.optional().catch(undefined),
  }),
});
/** The CLI's own id of the call, so that its notice and Koda's row are one (L05 §5.6). */
export function cliCallId(params: unknown) {
  const meta = Meta.safeParse(params).data?._meta;
  return meta?.callId ?? meta?.['claudecode/toolUseId'];
}

export function rpcHeaders({ params, method }: Rpc) {
  const headers = new Headers({
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
  });
  const version = args.safeParse(params?._meta).data?.[PROTOCOL_VERSION_META_KEY];
  if (version !== undefined) {
    headers.set(
      'mcp-protocol-version',
      z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .parse(version),
    );
    headers.set('mcp-method', method);
    if (method === 'tools/call')
      headers.set(
        'mcp-name',
        z
          .string()
          .regex(/^[A-Za-z0-9_.-]{1,128}$/)
          .parse(params?.name),
      );
  }
  return headers;
}
