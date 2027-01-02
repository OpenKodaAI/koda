import * as z from 'zod';
import type { ConnectionTransport } from '../../provider-net';
import { read } from '../native/request';
import { invalid } from '../native/auth';

const api = 'https://api.notion.com';
const id = z
  .string()
  .regex(/^(?:[a-f0-9]{32}|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/i)
  .transform((s) => s.replaceAll('-', '').toLowerCase());
const member = z.object({ id, name: z.string().max(256) });
const self = z.object({ workspace: member, user: member });
const bot = z.object({ type: z.literal('bot'), bot: z.object({ workspace_id: id }) });
const page = z.object({ object: z.literal('page'), id });
const results = z.object({ object: z.literal('list'), results: z.array(page).max(1) });
const limit = 2 * 1024 * 1024;

/** Nothing when the answer does not name a workspace: then nobody knows whose account this is. */
export function notionIdentity(value: unknown) {
  const parsed = self.safeParse(value);
  if (!parsed.success) return;
  const { workspace, user } = parsed.data;
  return {
    externalId: workspace.id,
    name: workspace.name || user.name || workspace.id,
    handle: user.name || user.id,
  };
}

export async function probeNotion(
  transport: ConnectionTransport,
  token: string,
  signal: AbortSignal,
) {
  const headers = {
    Authorization: 'Bearer ' + token,
    'Notion-Version': '2026-12-01',
    'Content-Type': 'application/json',
  };
  const allowedOrigins = [api];
  async function request<T>(path: string, schema: z.ZodType<T>, body?: object) {
    const req = new Request(api + '/v1/' + path, {
      headers,
      signal,
      redirect: 'error',
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
    });
    const response = await transport.send(req, { kind: 'integration', origins: allowedOrigins });
    if (!response.ok) {
      await response.body?.cancel();
      return invalid();
    }
    const value: unknown = JSON.parse((await read(response, limit)).toString('utf8'));
    const result = schema.safeParse(value);
    return result.success ? result.data : invalid();
  }
  const externalId = (await request('users/me', bot)).bot.workspace_id;
  const first = (
    await request('search', results, {
      page_size: 1,
      filter: { property: 'object', value: 'page' },
    })
  ).results[0];
  const scopes: string[] = [];
  if (first) {
    const selected = await request('pages/' + first.id, page);
    if (selected.id !== first.id) return invalid();
    scopes.push('read_content');
  }
  return { externalId, allowedOrigins, scopes };
}
