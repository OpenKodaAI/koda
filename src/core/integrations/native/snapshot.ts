import * as graph from './graph';
import { createHash } from 'node:crypto';
import * as z from 'zod';
import { KodaError } from '../../kernel';
import type { ConnectorAccount, Picked } from '../../knowledge';
import type { Client } from './request';
import type { NativeContext } from './ports';
import * as drive from './drive';
import * as dropbox from './dropbox';
import { unavailable } from './auth';

export type Selection = readonly Picked[];
type Changes = NonNullable<ConnectorAccount['changes']>;
const continuation = z.strictObject({
  fingerprint: z.string(),
  tokens: z.array(z.string().min(1)),
});
function checkpoint(fingerprint: string, raw: string | undefined) {
  if (!raw || raw.length > 8192) return;
  try {
    const value = continuation.safeParse(JSON.parse(raw));
    return value.success && value.data.fingerprint === fingerprint ? value.data.tokens : undefined;
  } catch {
    return;
  }
}
function source(c: Client) {
  if (c.id === 'google-drive') return drive;
  if (c.id === 'microsoft') return graph;
  if (c.id === 'dropbox') return dropbox;
  return unavailable();
}
export async function snapshot(
  c: Client,
  ctx: NativeContext,
  selection: Selection,
  cursor: string | undefined,
): ReturnType<Changes> {
  const fingerprint = createHash('sha256')
    .update(JSON.stringify([ctx.accountId, c.id, selection.map((s) => s.externalId)]))
    .digest('hex');
  const result = await source(c).snapshot(c, selection, checkpoint(fingerprint, cursor));
  const next = JSON.stringify({ fingerprint, tokens: result.tokens });
  if (next.length > 8192) throw new KodaError('knowledge.source_unavailable');
  return { files: result.files, cursor: next, ...(result.unchanged ? { removed: [] } : {}) };
}
export function browse(
  c: Client,
  ctx: NativeContext,
  input: Parameters<ConnectorAccount['browse']>[0],
) {
  if (ctx.accountId !== input.accountId) throw new KodaError('integrations.account_mismatch');
  if (c.id === 'microsoft' && (input.brand === 'onedrive' || input.brand === 'sharepoint'))
    return graph.browse(c, input.parentId, input.brand === 'sharepoint');
  if (input.brand !== c.id) throw new KodaError('integrations.account_mismatch');
  return source(c).browse(c, input.parentId);
}
export function readFile(c: Client, id: string, mime: string) {
  return source(c).readFile(c, id, mime);
}
