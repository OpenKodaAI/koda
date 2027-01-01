import * as z from 'zod';
import type { Clock } from '../../kernel';
import { KodaError } from '../../kernel';
import { contentClass, type GuardedFetch, type GuardedResponse } from '../../provider-net';
import type { NativeToolSpec } from '../ui/spec';
import type { MediaWorker } from '../../uploads';
import { htmlToMarkdown, htmlToText, MAX_CONVERT_CHARS, stripDropped, titleOf } from './html';
import { normaliseUrl } from './run-urls';

/**
 * `web_fetch` (L08 §5.10 web group): one GET through `net.guardedFetch` (`web-fetch` row of L03
 * §5.11: address rules, redirects, size cap, no cookies), HTML as Markdown or text, text types as
 * they are. The result is untrusted and taints, except a loopback fetch of the session's own dev
 * server (L08 §5.10). A per-session cache answers the same URL for 15 minutes. The media worker
 * processes only the body released by the network guard, without fetching linked resources.
 */

export const WebFetchInputSchema = z.strictObject({
  url: z.string().min(1).max(2_048),
  format: z.enum(['markdown', 'text']).default('markdown'),
  max_bytes: z
    .number()
    .int()
    .min(1_024)
    .max(10 * 1024 * 1024)
    .optional(),
});

export type WebFetchInput = z.infer<typeof WebFetchInputSchema>;

export interface WebFetchOutput {
  url: string;
  status: number;
  content_type: string;
  title?: string;
  content: string;
}

export const WEB_FETCH_CACHE_MS = 15 * 60_000;
const CACHE_ENTRIES = 256;

const HTML = new Set(['text/html', 'application/xhtml+xml']);
const TEXTUAL =
  /^(?:text\/[a-z0-9.+-]+|application\/(?:json|xml|javascript|[a-z0-9.-]+\+(?:json|xml)))$/;

function decode(response: GuardedResponse): string {
  const charset = /charset\s*=\s*"?([A-Za-z0-9._:-]+)/i.exec(
    response.headers.get('content-type') ?? '',
  )?.[1];
  try {
    return new TextDecoder(charset ?? 'utf-8').decode(response.body);
  } catch {
    return new TextDecoder('utf-8').decode(response.body);
  }
}

type Converters = Pick<MediaWorker, 'pdf' | 'markdown'>;
function check(signal: AbortSignal) {
  if (signal.aborted) throw new KodaError('rpc.cancelled');
}

async function convert(media: Converters, input: string | Uint8Array, signal: AbortSignal) {
  try {
    if (typeof input === 'string') {
      const bytes = new TextEncoder().encode(stripDropped(input.slice(0, MAX_CONVERT_CHARS)));
      return await media.markdown(bytes, 'article', signal);
    }
    return await media.pdf(input, undefined, signal);
  } catch {
    check(signal);
    throw new KodaError('tool.unsupported_content');
  }
}

async function render(
  response: GuardedResponse,
  format: WebFetchInput['format'],
  signal: AbortSignal,
  media?: Converters,
): Promise<WebFetchOutput> {
  const type = response.contentType ?? '';
  const base = { url: response.url, status: response.status, content_type: type };
  if (HTML.has(type)) {
    const body = decode(response);
    const title = titleOf(body);
    const html = media ? await convert(media, body, signal) : body;
    const content = format === 'markdown' ? htmlToMarkdown(html) : htmlToText(html);
    return { ...base, ...(title !== undefined ? { title } : {}), content };
  }
  if (type === 'application/pdf' && media)
    return { ...base, content: await convert(media, response.body, signal) };
  if (TEXTUAL.test(type) || (type === '' && response.body.byteLength === 0)) {
    return { ...base, content: decode(response) };
  }
  // Never the remote `Content-Type` itself: it is attacker-chosen text (adv-m3 tools #6).
  const kind = contentClass(type === '' ? null : type);
  throw new KodaError('tool.unsupported_content', { detail: kind, params: { contentType: kind } });
}

interface Cached {
  at: number;
  output: WebFetchOutput;
  loopback: boolean;
}

export function webFetchTool(deps: {
  guarded: GuardedFetch;
  clock: Clock;
  media?: Converters;
}): NativeToolSpec<WebFetchInput, WebFetchOutput> {
  const cache = new Map<string, Cached>();

  function remember(key: string, entry: Cached): void {
    cache.delete(key);
    cache.set(key, entry);
    for (const oldest of cache.keys()) {
      if (cache.size <= CACHE_ENTRIES) break;
      cache.delete(oldest);
    }
  }

  return {
    name: 'web_fetch',
    group: 'web',
    origin: 'native',
    description:
      'Fetch one http(s) page and return its content as Markdown (default) or plain text. Private and local addresses are refused, except a dev server your own shell job runs on this machine.',
    input: WebFetchInputSchema,
    classes: ['read', 'network'],
    taints: true,
    timeout: { defaultMs: 30_000, maxMs: 60_000 },
    maxResultTokens: 8_000,
    concurrency: 'parallel',
    deferred: false,
    view: {
      kind: 'web',
      labelKey: 'tool.label.fetched',
      activityKey: 'tool.activity.fetching',
      target: (input) => input.url,
    },
    available: () => true,
    async execute(input, ctx) {
      check(ctx.signal);
      const normalised = normaliseUrl(input.url);
      if (normalised === null) throw new KodaError('net.blocked_scheme');
      const key = [ctx.sessionId, normalised, input.format, input.max_bytes ?? ''].join('\n');
      const now = deps.clock.now();
      const hit = cache.get(key);
      let entry: Cached;
      if (hit && now - hit.at < WEB_FETCH_CACHE_MS) {
        entry = hit;
      } else {
        const response = await deps.guarded.fetch('web-fetch', normalised, {
          sessionId: ctx.sessionId,
          local: ctx.local,
          maxBytes: input.max_bytes,
          signal: ctx.signal,
        });
        check(ctx.signal);
        const output = await render(response, input.format, ctx.signal, deps.media);
        check(ctx.signal);
        entry = { at: now, output, loopback: response.loopback };
        remember(key, entry);
      }
      // L08 §5.10: a fetch of the session's own loopback dev server does not taint.
      const untrusted = entry.loopback ? null : { source: 'web_fetch', origin: entry.output.url };
      return { output: entry.output, untrusted };
    },
  };
}
