import { createHash } from 'node:crypto';
import { isKodaError } from '../../kernel';
import type { GuardedFetch, MediaAllowlist } from '../../provider-net';
import type { BlockMedia, ImageRequest } from './block-media';
import type { ToolCtx } from './spec';

/**
 * Link previews of agent blocks (L03 §5.10, L08 §5.11): resolved at tool time only for a host on
 * `media_allowlist` in an untainted session, through the guard (`block-resolve`); otherwise the
 * Core stores the URL alone and the renderer offers "Show preview". Page text is data shown as
 * text (never HTML), cut to the block's limits.
 */

export interface Preview {
  url: string;
  site: string;
  title: string;
  description?: string;
  image?: string;
  remoteImage?: { url: string; host: string };
  favicon?: string;
}

const SHORT = 500;
const LABEL = 200;

function decodeEntities(text: string): string {
  return text
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function meta(html: string, name: string): string | undefined {
  const tags = html.match(/<meta\b[^<>]*>/gi) ?? [];
  for (const tag of tags) {
    const key = /\b(?:property|name)\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1];
    if (key?.toLowerCase() !== name) continue;
    const content = /\bcontent\s*=\s*["']([^"']*)["']/i.exec(tag)?.[1];
    if (content !== undefined) return decodeEntities(content).trim();
  }
  return undefined;
}

function titleOf(html: string): string | undefined {
  const raw = /<title[^>]*>([^<]*)<\/title>/i.exec(html)?.[1];
  return raw === undefined ? undefined : decodeEntities(raw).trim();
}

export function bareUrlPreview(url: string): Preview {
  return { url, site: new URL(url).hostname.slice(0, LABEL), title: url.slice(0, SHORT) };
}

function iconOf(html: string): string | undefined {
  for (const tag of html.match(/<link\b[^<>]*>/gi) ?? []) {
    const rel = /\brel\s*=\s*["']([^"']*)["']/i.exec(tag)?.[1];
    if (!rel?.toLowerCase().split(/\s+/).includes('icon')) continue;
    const href = /\bhref\s*=\s*["']([^"']*)["']/i.exec(tag)?.[1];
    if (href) return decodeEntities(href);
  }
  return undefined;
}

function resource(raw: string | undefined, base: string) {
  if (!raw || raw.length > 2_048) return;
  const url = URL.parse(raw, base);
  if (!url || url.username || url.password || !/^https?:$/.test(url.protocol)) return;
  if (url.href.length > 2_048 || url.hostname.length > 253) return;
  return { url: url.href, host: url.hostname };
}

export function createLinkPreviews(deps: {
  guarded: GuardedFetch;
  allowlist: MediaAllowlist;
  media: BlockMedia;
  canLoadImages?: (messageId: string) => boolean;
}) {
  async function resolve(url: string, ctx: ImageRequest, messageId?: string): Promise<Preview> {
    const response = await deps.guarded.fetch(
      'previewId' in ctx ? 'link-preview' : 'block-resolve',
      url,
      { signal: ctx.signal },
    );
    const bare = bareUrlPreview(url);
    if (response.status !== 200 || response.contentType !== 'text/html') return bare;
    const html = new TextDecoder().decode(response.body);
    const title = meta(html, 'og:title') ?? titleOf(html);
    const description = meta(html, 'og:description') ?? meta(html, 'description');
    const site = meta(html, 'og:site_name');
    const out: Preview = {
      url,
      site: (site ?? bare.site).slice(0, LABEL),
      title: (title ?? bare.title).slice(0, SHORT),
    };
    if (description) out.description = description.slice(0, SHORT);
    return withImages(out, html, response.url, ctx, messageId);
  }

  async function withImages(
    out: Preview,
    html: string,
    base: string,
    ctx: ImageRequest,
    messageId?: string,
  ) {
    const image = resource(meta(html, 'og:image'), base);
    const icon = resource(iconOf(html), base);
    const permitted = () => messageId === undefined || deps.canLoadImages?.(messageId) === true;
    if (image && permitted()) {
      const stored = await deps.media.remoteImage(image.url, ctx);
      if (stored) out.image = `koda-blob://${stored.blobId}`;
      else out.remoteImage = image;
    }
    if (icon && permitted()) {
      const favicon = icon.url === image?.url ? out.image : await loadIcon(icon.url, ctx);
      if (favicon) out.favicon = favicon;
    }
    if (!permitted()) {
      delete out.image;
      delete out.favicon;
      if (image) out.remoteImage = image;
    }
    return out;
  }

  async function loadIcon(url: string, ctx: ImageRequest) {
    const stored = await deps.media.remoteImage(url, ctx);
    return stored ? `koda-blob://${stored.blobId}` : undefined;
  }

  async function preview(url: string, ctx: ToolCtx): Promise<Preview> {
    if (ctx.taint === 'tainted' || deps.allowlist.source(new URL(url)) === null)
      return bareUrlPreview(url);
    try {
      return await resolve(url, ctx);
    } catch (error) {
      if (isKodaError(error)) return bareUrlPreview(url);
      throw error;
    }
  }

  function requested(input: { url: string; messageId?: string | undefined }, signal?: AbortSignal) {
    const previewId = createHash('sha256')
      .update(JSON.stringify([input.messageId, input.url]))
      .digest('hex');
    return resolve(input.url, { previewId, signal }, input.messageId);
  }
  return { preview, requested };
}

export type LinkPreviews = ReturnType<typeof createLinkPreviews>;
