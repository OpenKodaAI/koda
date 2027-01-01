import {
  REMOTE_IMAGE_PLACEHOLDER_SRC,
  type MessageBlockEntity,
} from '@koda/contracts/entities/message-blocks';
import type { BlockMedia } from './block-media';
import { bareUrlPreview, type LinkPreviews } from './link-preview';
import { checkBlock, localSources, remoteUrls, sourceKind } from './render-check';
import {
  RenderBlockInputSchema,
  type RenderBlockInput,
  type RenderableBlock,
} from './render-schemas';
import type { NativeToolSpec, ToolCtx } from './spec';

/**
 * `render_block` (L08 §5.10, §5.11): validates the block, resolves what the Core fills (previews,
 * images as blobs, file facts) and places it in the run's message. A block naming a remote URL has
 * class `network`, so L09 decides it (denied in `plan`, asked while tainted for a URL not in
 * `run_urls`); otherwise it is inert.
 */

export interface RenderBlockDeps {
  media: BlockMedia;
  previews: LinkPreviews;
  agentExists: (agentId: string) => boolean;
}

const blobSrc = (id: string) => `koda-blob://${id}`;

/**
 * A remote source the Core did not fetch (host not on `media_allowlist`, or a tainted run): kept as
 * the click-to-load placeholder (L03 §5.10), never dropped and never loaded directly.
 */
function remoteOf(source: string): { url: string; host: string } | null {
  if (sourceKind(source) !== 'remote') return null;
  try {
    const url = new URL(source);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return { url: url.href.slice(0, 2_048), host: url.hostname };
  } catch {
    return null;
  }
}

async function imageSrc(source: string, deps: RenderBlockDeps, ctx: ToolCtx) {
  if (sourceKind(source) === 'remote') return deps.media.remoteImage(source, ctx);
  return deps.media.localImage(source, ctx);
}

/** The block as stored: Core-filled fields set, remote images not fetched kept as placeholders. */
export async function resolveBlock(
  block: RenderableBlock,
  deps: RenderBlockDeps,
  ctx: ToolCtx,
): Promise<MessageBlockEntity> {
  switch (block.type) {
    case 'cards': {
      const cards = [];
      for (const { image, ...card } of block.cards) {
        const stored = image === undefined ? null : await imageSrc(image, deps, ctx);
        const remote = image === undefined || stored ? null : remoteOf(image);
        cards.push(
          stored
            ? { ...card, image: blobSrc(stored.blobId) }
            : remote
              ? { ...card, remoteImage: remote }
              : card,
        );
      }
      return { ...block, cards };
    }
    case 'images': {
      const images = [];
      for (const [i, image] of block.images.entries()) {
        const stored = await imageSrc(image.source, deps, ctx);
        if (!stored) {
          const remote = remoteOf(image.source);
          if (remote) {
            images.push({
              id: `img_${i}`,
              src: REMOTE_IMAGE_PLACEHOLDER_SRC,
              remote,
              alt: image.alt,
              width: 0,
              height: 0,
            });
          }
          continue;
        }
        const { blobId, width, height } = stored;
        images.push({ id: `img_${i}`, src: blobSrc(blobId), alt: image.alt, width, height });
      }
      return { type: 'images', images };
    }
    case 'link': {
      const preview = await deps.previews.preview(block.url, ctx);
      return { type: 'link', ...preview, ...(block.layout ? { layout: block.layout } : {}) };
    }
    case 'links': {
      const links = [];
      for (const url of block.urls) links.push(await deps.previews.preview(url, ctx));
      return { type: 'links', links };
    }
    case 'sources':
      return {
        type: 'sources',
        sources: block.sources.map((s) => ({ ...bareUrlPreview(s.url), title: s.title })),
      };
    case 'file':
      return { type: 'file', ...(await deps.media.file(block.source, ctx)) };
    default:
      return block;
  }
}

export function renderBlockTool(
  deps: RenderBlockDeps,
): NativeToolSpec<RenderBlockInput, { ok: true; block_index: number }> {
  return {
    name: 'render_block',
    group: 'ui',
    origin: 'native',
    description:
      'Show a rich block in your message: cards, list, stats, table, chart, link, links, images, sources or file. Use it for structured results the person should see, not for plain text.',
    input: RenderBlockInputSchema,
    // A local source is a file read (adv-m3 tools #19): `read` goes through the decision, which
    // applies the path rules and the sensitive-name check like `read_file`.
    classes: (input) => [
      ...(remoteUrls(input.block).length > 0 ? (['network'] as const) : []),
      ...(localSources(input.block, (id) => id).length > 0 ? (['read'] as const) : []),
    ],
    taints: false,
    timeout: { defaultMs: 30_000, maxMs: 60_000 },
    maxResultTokens: 1_000,
    concurrency: 'serial',
    deferred: false,
    view: { kind: 'block', labelKey: 'tool.label.used', activityKey: 'tool.activity.using' },
    available: () => true,
    async execute(input, ctx) {
      checkBlock(input.block, deps.agentExists);
      let untrusted: { source: string; origin: string } | null = null;
      const checks: Array<() => void> = [];
      const request: ToolCtx = {
        ...ctx,
        markSource(path, check) {
          if (check) checks.push(check);
          if (path) {
            request.taint = 'tainted';
            untrusted = { source: 'render_block', origin: path };
          }
        },
      };
      const block = await resolveBlock(input.block, deps, request);
      ctx.signal.throwIfAborted();
      for (const check of checks) check();
      const handle = ctx.showBlock(block);
      return { output: { ok: true, block_index: handle.index }, untrusted };
    },
  };
}
