import type { ModelProfile } from '@koda/contracts/entities/model';
import { isPictureTool, type AttachmentPart, type Attachments } from '../../uploads';
import type { ContextRun, HistoryEntry } from '../ports';
import type { ContextResources } from './resources';
import { attachmentRef } from '../compaction/layout';
import { o200kCount } from '../tokens/tokenizer';

export function imageTokens(brand: string, width: number, height: number) {
  const ratio = Math.min(1, 2048 / Math.max(1, width, height));
  const w = Math.max(1, Math.round(width * ratio)),
    h = Math.max(1, Math.round(height * ratio));
  const tiles = Math.ceil(w / 512) * Math.ceil(h / 512);
  if (brand === 'openai') return 85 + 170 * tiles;
  if (brand === 'google') return 258 * tiles;
  return Math.ceil((w * h) / 750);
}

function tokenCost(
  brand: string,
  part: AttachmentPart,
  file: ReturnType<Attachments['list']>[number] | undefined,
) {
  if (part.type === 'text') return o200kCount(part.text);
  if (part.type === 'image') return imageTokens(brand, file?.width ?? 2048, file?.height ?? 2048);
  return file?.mime === 'application/pdf' ? (file.pageCount ?? 1) * 1500 : 0;
}

export async function withFiles(
  attachments: ContextResources['attachments'],
  entries: readonly HistoryEntry[],
  run: ContextRun,
  profile: ModelProfile,
  signal?: AbortSignal,
  visible?: ReadonlySet<string>,
  pruned?: ReadonlySet<string>,
  toolImage?: ContextResources['toolImage'],
) {
  const readToolImage = profile.input.includes('image') ? toolImage : undefined;
  if (!attachments && !readToolImage) return entries;
  const out: HistoryEntry[] = [];
  let imageSlots = 20;
  let exposed = false;
  async function adaptAssistant(e: Extract<HistoryEntry, { kind: 'assistant' }>) {
    if (!readToolImage || !imageSlots) return e;
    const toolCalls = [...e.toolCalls];
    for (let n = toolCalls.length - 1; n >= 0 && imageSlots > 0; n--) {
      const c = toolCalls[n]!;
      if (
        !isPictureTool(c.toolName) ||
        c.status !== 'done' ||
        c.resolution ||
        pruned?.has(c.stepId)
      )
        continue;
      const data = await readToolImage({
        stepId: c.stepId,
        runId: run.runId,
        sessionId: run.sessionId,
        modelId: run.modelId,
        ...(signal ? { signal } : {}),
      });
      if (!data) continue;
      toolCalls[n] = {
        ...c,
        image: {
          bytes: data.image,
          mediaType: data.mediaType,
          tokens: imageTokens(run.providerBrand, data.width, data.height),
        },
      };
      imageSlots--;
    }
    return { ...e, toolCalls };
  }

  async function adaptUser(e: Extract<HistoryEntry, { kind: 'user' }>) {
    if (!attachments) return e;
    const files = attachments.list(e.messageId);
    if (!files.length) return e;
    const skipOrdinals = new Set(
      files.flatMap((_, n) => (pruned?.has(attachmentRef(e.messageId, n)) ? [n] : [])),
    );
    if (skipOrdinals.size === files.length) {
      return {
        ...e,
        attachments: files.map((f) => ({
          name: f.name,
          tokens: 0,
          part: { type: 'text' as const, text: '' },
        })),
      };
    }
    const parts = await attachments.parts(e.messageId, profile, signal, {
      runId: run.runId,
      modelId: run.modelId,
      principal: e.principal ?? run.initiatingPrincipal,
      reader: run.initiatingPrincipal,
      skipOrdinals,
      imageSlots,
    });
    if (!exposed && parts.some((_, n) => !skipOrdinals.has(n))) {
      attachments.expose(run.sessionId);
      exposed = true;
    }
    return {
      ...e,
      attachments: parts.map((part, n) => {
        const file = files[n];
        const name = file?.name ?? 'attachment';
        if (part.type === 'image') imageSlots--;
        return { part, name, tokens: tokenCost(run.providerBrand, part, file) };
      }),
    };
  }

  // Newer messages have first claim on the shared image slots, including tool output.
  for (const e of [...entries].reverse()) {
    if (
      (visible && !visible.has(e.messageId)) ||
      e.status === 'deleted' ||
      e.status === 'superseded' ||
      e.branch !== 'current'
    ) {
      out.push(e);
      continue;
    }
    out.push(e.kind === 'assistant' ? await adaptAssistant(e) : await adaptUser(e));
  }
  return out.reverse();
}
