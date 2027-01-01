import * as z from 'zod';
import { explained } from './explain';
import { NAVIGATION_MS } from './limits';
import { dialogNotes, takeSnapshot, whereabouts } from './observe';
import type { Env } from './operation';
import { inPage, pageResult, readerOf } from './pages';
import { needsPerson } from './person-hint';
import { planOf, type Performing, type Plan } from './plan';
import { domainOf } from './target';

export const LOOKS = ['read', 'network'] as const;

export const RefSchema = z
  .string()
  .regex(
    /^s\d{1,9}(?:f\d{1,6})?e\d{1,9}$/,
    'Use a ref of the last browser_snapshot, such as s3e12.',
  );

/** The page as the model reads it. */
export async function view(env: Env, run: Performing, pageId: string, source: string, first = '') {
  const text = await inPage(env, run, pageId, async (page, memory) => {
    const where = await whereabouts(page, memory);
    const snapshot = await takeSnapshot(readerOf(env), page);
    const hint = needsPerson(snapshot, page.url());
    return `${first}${dialogNotes(memory)}${where}\n${hint}\n${snapshot}`.replace('\n\n', '\n');
  });
  return pageResult(env, run.ctx, source, text);
}

export function look(name: string, perform: Plan['perform'], target = name): Promise<Plan> {
  return Promise.resolve(planOf({ kind: 'browser', class: 'observe', name, target, perform }));
}

/** A new address asks as the network rules of L09 say. A session answer covers its domain. */
export function navigation(
  name: string,
  url: string,
  perform: Plan['perform'],
  params: Record<string, unknown> = {},
): Plan {
  const domain = domainOf(url);
  return planOf({
    kind: 'browser',
    class: 'navigate',
    name,
    params,
    target: url.slice(0, 512),
    binding: [name, url, params],
    urls: /^https?:/.test(url) ? [url] : [],
    ...(domain ? { domain } : {}),
    perform,
  });
}

export async function go(env: Env, run: Performing, pageId: string, url: string, source: string) {
  const { httpStatus } = await env.pages.navigate(run.ctx.runId, pageId, url, {
    timeoutMs: NAVIGATION_MS,
    signal: AbortSignal.any([run.ctx.signal, run.step.signal]),
  });
  const status = httpStatus === null ? '' : `HTTP status: ${String(httpStatus)}\n`;
  return view(env, run, pageId, source, status).catch((error: unknown) => {
    throw explained(error, 'The page opened.');
  });
}

export const UrlSchema = z.url({ protocol: /^https?$/ }).max(8_192);
