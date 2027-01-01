import { KodaError } from '../kernel';
import type { Client } from './client';
import { fail, id, obj, parse, row, segment, type Row } from './protocol';
import * as z from 'zod';

/** The webhooks of a repository at its provider (L20 §3.2, L18 §5.16). */

export interface Hook {
  url: string;
  /** A `secret://` reference. It is read here, right before the request. */
  secretRef: string;
}

const GITHUB = ['pull_request', 'pull_request_review', 'issues', 'workflow_run', 'release'];
const BITBUCKET = ['created', 'updated', 'fulfilled', 'rejected'].map((e) => 'pullrequest:' + e);
/** The provider may have made the hook although no answer arrived. */
const OPEN = new Set(['net.timeout', 'net.unreachable', 'forge.unavailable', 'net.too_large']);

function body(c: Client, { url, secretRef }: Hook): Row {
  if (!url.startsWith('https://')) fail('forge.hook_permission');
  const secret = c.d.hookSecret?.(secretRef);
  if (!secret) fail('secret.not_found');
  if (c.gh)
    return {
      name: 'web',
      active: true,
      events: GITHUB,
      config: { url, secret, content_type: 'json' },
    };
  if (c.gl)
    return {
      url,
      token: secret,
      merge_requests_events: true,
      issues_events: true,
      pipeline_events: true,
    };
  return { url, secret, description: 'Koda', active: true, events: BITBUCKET };
}

const codeOf = (error: unknown) => (error instanceof KodaError ? error.code : null);

async function permitted<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    // A token that may read the repository answers 404 or 403 for its hooks.
    if (['integrations.scope_missing', 'forge.not_found'].includes(codeOf(error) ?? ''))
      fail('forge.hook_permission');
    throw error;
  }
}

/** Our address is in no other hook, so it tells whether a lost request was carried out. */
async function find(c: Client, url: string): Promise<string | undefined> {
  const list = await c.get('/hooks?per_page=100');
  const values = parse(z.array(obj).max(3000), c.bb ? row(list).values : list);
  const found = values.find((hook) => (c.gh ? row(hook.config).url : hook.url) === url);
  return found && id(found.id ?? found.uuid);
}

export function register(c: Client, hook: Hook): Promise<string> {
  return permitted(() =>
    c.receipts.verify(async () => {
      try {
        const made = row(await c.write('/hooks', body(c, hook)));
        return id(made.id ?? made.uuid);
      } catch (error) {
        if (!OPEN.has(codeOf(error) ?? '')) throw error;
        const found = await find(c, hook.url).catch(() => undefined);
        if (found === undefined) throw error;
        return found;
      }
    }),
  );
}

/** Both of these set a state, so a request whose answer was lost is sent again. */
function repeatable(c: Client, path: string, method: string, value?: Row) {
  return permitted(() =>
    c.receipts.verify(() => {
      c.receipts.confirm(path, method, value);
      return c.write(path, value, method);
    }),
  );
}

export async function update(c: Client, hookId: string, hook: Hook): Promise<void> {
  await repeatable(c, '/hooks/' + segment(hookId), c.gh ? 'PATCH' : 'PUT', body(c, hook));
}

export async function remove(c: Client, hookId: string): Promise<void> {
  const path = '/hooks/' + segment(hookId);
  try {
    await c.receipts.verify(() => {
      c.receipts.confirm(path, 'DELETE', undefined);
      return c.write(path, undefined, 'DELETE');
    });
  } catch (error) {
    if (codeOf(error) !== 'forge.not_found') throw error;
  }
}
