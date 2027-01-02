import {
  ServiceBlockSchema,
  type ServiceBlockEntity,
  type ServiceItemEntity,
} from '@koda/contracts/entities/service-card';
import * as z from 'zod';
import {
  actionsFor,
  buildCard,
  picturesOf,
  type CardInput,
  type Runnable,
} from '../../integrations';
import type { GuardedFetch } from '../../provider-net';
import type { Storage } from '../../storage';
import { bindToolImage, imageMime, type ToolCallRequest } from '../../tools';
import type { MediaWorker } from '../../uploads';
import type { Kernel } from './types';

/** How long a finished call waits for the pictures of its card. */
const PICTURES_MS = 4_000;
const PICTURE_BYTES = 3 * 1024 * 1024;
const ANSWER_IMAGES = 4;
const ANSWER_IMAGE_BYTES = 10 * 1024 * 1024;

const ImagePart = z.looseObject({
  type: z.literal('image'),
  data: z.string().max(Math.ceil((ANSWER_IMAGE_BYTES * 4) / 3) + 4),
});

export interface ServiceCardDeps {
  blobs: Storage['blobs'];
  media: Pick<MediaWorker, 'image'>;
  guarded(): GuardedFetch;
  redact<T>(value: T): T;
  /** Which tools the person can run with an account. */
  runnable(integrationId: string, accountId: string): Runnable;
}

export interface FinishedCall extends Omit<CardInput, 'integrationId' | 'toolCallId'> {
  integrationId: string | null;
  call: Pick<ToolCallRequest, 'stepId' | 'sessionId' | 'runId' | 'agentId'>;
  signal: AbortSignal;
}

export interface ShownAnswer {
  /** The answer for the model, whose pictures go beside the text. */
  value: unknown;
  card?: ServiceBlockEntity;
}

const address = (blobId: string) => `koda-blob://${blobId}`;

/**
 * What a person sees of the answer of a service (L08 §9.4). The call has ended well by now, so
 * nothing here may fail it: without a picture or without a card, the answer stays.
 */
export function serviceCardBuilder(k: Kernel, deps: ServiceCardDeps) {
  /** A picture inside an MCP answer. The model gets the first one, as it gets a screenshot. */
  async function answerImages(value: unknown, input: FinishedCall) {
    const shown: string[] = [];
    if (!Array.isArray(value)) return { value, shown };
    const parts: unknown[] = [];
    for (const part of value as unknown[]) {
      const image = shown.length < ANSWER_IMAGES ? ImagePart.safeParse(part).data : undefined;
      const bytes = image ? Buffer.from(image.data, 'base64') : undefined;
      const mime = bytes ? imageMime(bytes) : null;
      if (!bytes || mime === null) {
        parts.push(part);
        continue;
      }
      const owner = { kind: 'tool_result' as const, id: input.call.stepId };
      const { id } = await deps.blobs.put(bytes, owner, { mime });
      if (shown.length === 0) {
        const raster = await deps.media.image(bytes, 'model-image', input.signal);
        await bindToolImage({ blobs: deps.blobs }, { ...input.call, signal: input.signal }, raster);
      }
      shown.push(address(id));
      parts.push({ type: 'image', mimeType: mime });
    }
    return { value: parts, shown };
  }

  async function picture(url: string, stepId: string, signal: AbortSignal) {
    const response = await deps
      .guarded()
      .fetch('image-proxy', url, { signal, maxBytes: PICTURE_BYTES, allowedOnce: true });
    const mime = response.status === 200 ? imageMime(response.body) : null;
    if (mime === null) return undefined;
    const owner = { kind: 'tool_result' as const, id: stepId };
    return address((await deps.blobs.put(response.body, owner, { mime })).id);
  }

  /**
   * Loads the pictures whose host belongs to the service (L03 §5.10). The service named the
   * address, not the model, and the host is in Koda's own list. Another host stays behind a click.
   */
  async function withPictures(
    card: ServiceBlockEntity,
    signal: AbortSignal,
  ): Promise<ServiceBlockEntity> {
    const known = picturesOf(card.integrationId);
    const deadline = new AbortController();
    const cancel = k.clock.setTimer(PICTURES_MS, () => deadline.abort());
    const both = AbortSignal.any([signal, deadline.signal]);
    try {
      const items = await Promise.all(
        card.items.map(async (item): Promise<ServiceItemEntity> => {
          const { remoteImage, ...rest } = item;
          if (!remoteImage || item.image) return item;
          if (!known(remoteImage.host)) return item;
          const image = await picture(remoteImage.url, card.toolCallId, both).catch(
            () => undefined,
          );
          return image ? { ...rest, image } : item;
        }),
      );
      return { ...card, items };
    } finally {
      cancel();
    }
  }

  function withActions(card: ServiceBlockEntity): ServiceBlockEntity {
    const { accountId, integrationId } = card;
    if (!accountId || card.outcome === 'deleted') return card;
    const runnable = deps.runnable(integrationId, accountId);
    return {
      ...card,
      items: card.items.map((item) => {
        const actions = actionsFor(integrationId, item, runnable);
        return actions.length ? { ...item, actions } : item;
      }),
    };
  }

  function withShown(card: ServiceBlockEntity, shown: readonly string[]): ServiceBlockEntity {
    if (shown.length === 0) return card;
    return {
      ...card,
      items: card.items.map((item, index) => {
        const image = shown[index];
        if (!image) return item;
        const { remoteImage: _, ...rest } = item;
        return { ...rest, image };
      }),
    };
  }

  async function cardOf(input: FinishedCall, shown: readonly string[]) {
    const { integrationId, call, signal } = input;
    if (!integrationId) return undefined;
    const clean = deps.redact({ args: input.args, value: input.value });
    const built = buildCard({ ...input, ...clean, integrationId, toolCallId: call.stepId });
    if (!built) return undefined;
    const card = withActions(await withPictures(withShown(built, shown), signal));
    const valid = ServiceBlockSchema.safeParse(card);
    if (valid.success) return valid.data;
    k.logger.warn('service card refused', { integrationId, tool: input.tool });
    return undefined;
  }

  return async function shownAnswer(input: FinishedCall): Promise<ShownAnswer> {
    const pictures = await answerImages(input.value, input).catch((error: unknown) => {
      k.logger.warn('pictures of a tool not stored', { error });
      return { value: input.value, shown: [] };
    });
    const card = await cardOf(input, pictures.shown).catch((error: unknown) => {
      k.logger.warn('service card not made', { error });
      return undefined;
    });
    return { value: pictures.value, ...(card ? { card } : {}) };
  };
}
