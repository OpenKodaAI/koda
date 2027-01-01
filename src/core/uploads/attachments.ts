import { acceptsNativeFile } from '@koda/contracts/lib/attachment-input';
import type { AttachmentPart, AdaptOptions, Attachments, UploadClaims } from './ports';
import { KodaError } from '../kernel';
import { attachmentStore, messageLocation, type FileRow } from './attachment-store';
import type { BlobVisibility } from './blob-owners';
import type { BlobAccess } from './blobs';
import { createDocumentParts, filePart, textPart, type TokenClipper } from './document-parts';
import { MODEL_IMAGE_BYTES } from './media-schema';
import type { UploadResources } from './resources';
import { readBlob } from './source';
import { createTranscripts } from './transcripts';
import type { AppendTranscript, VoiceProvider } from './voice-ports';

export interface Adaptation {
  visibility: BlobVisibility;
  provider: VoiceProvider;
  truncate: TokenClipper;
  appendTranscript: AppendTranscript;
}

function audioPlaceholder(file: FileRow) {
  const duration = file.durationMs === null ? 'unknown' : Math.round(file.durationMs / 1000) + 's';
  return `[audio ${file.name}, ${duration}]`;
}

export function createAttachments(
  deps: UploadResources,
  claims: UploadClaims,
  access: BlobAccess,
  adapt: Adaptation,
): Attachments {
  const store = attachmentStore(deps, claims, adapt.visibility);
  const transcripts = createTranscripts(
    deps,
    access.derivatives,
    adapt.provider,
    adapt.appendTranscript,
  );
  const docs = createDocumentParts(deps, access.derivatives, adapt.truncate);

  function guard(
    messageId: string,
    conversationId: string,
    file: FileRow,
    options: AdaptOptions,
    signal?: AbortSignal,
  ) {
    const sender = options.principal ?? 'local-desktop';
    const readers =
      options.reader && options.reader !== sender ? [options.reader, sender] : [sender];
    return () => {
      if (signal?.aborted) throw new KodaError('rpc.cancelled');
      if (
        messageLocation(deps, messageId).conversationId !== conversationId ||
        !store.files(messageId).some((row) => row.ord === file.ord && row.blobId === file.blobId)
      )
        throw new KodaError('blob.forbidden');
      for (const principal of readers) {
        if (
          principal !== 'local-desktop' &&
          !adapt.visibility.conversation(principal, conversationId)
        )
          throw new KodaError('blob.forbidden');
        access.authorize(principal, file.blobId);
      }
    };
  }
  async function image(
    file: FileRow,
    send: boolean,
    check: () => void,
    signal?: AbortSignal,
  ): Promise<AttachmentPart> {
    if (!send) return textPart(`[image ${file.name}, ${file.width}×${file.height}]`);
    const id = await access.derivatives.image(file.blobId, 'model-image', check, signal);
    const bytes = await readBlob(deps, id, MODEL_IMAGE_BYTES);
    const mediaType = (await deps.media.probe(bytes, file.name, signal)).mime;
    if (mediaType !== 'image/jpeg' && mediaType !== 'image/png')
      throw new KodaError('blob.not_found');
    return { type: 'image', image: bytes, mediaType };
  }
  const parts: Attachments['parts'] = async (messageId, model, signal, options = {}) => {
    const files = store.files(messageId);
    if (!files.length) return [];
    const location = messageLocation(deps, messageId);
    let slots = Math.max(0, Math.min(20, options.imageSlots ?? 20));
    const result: AttachmentPart[] = [];
    for (const file of files) {
      if (options.skipOrdinals?.has(file.ord)) {
        result.push(textPart(''));
        continue;
      }
      const check = guard(messageId, location.conversationId, file, options, signal);
      check();
      if (file.mime.startsWith('image/')) {
        result.push(await image(file, model.input.includes('image') && slots > 0, check, signal));
        slots--;
      } else if (acceptsNativeFile(file, model)) {
        result.push(filePart(file, await readBlob(deps, file.blobId)));
      } else if (file.mime.startsWith('audio/')) {
        const text = await transcripts.transcript({
          file,
          messageId,
          location,
          options,
          signal,
          check,
        });
        result.push(textPart(text ?? audioPlaceholder(file)));
      } else {
        result.push(textPart(await docs.text(file, check, true, signal)));
      }
      check();
    }
    return result;
  };
  const read: Attachments['read'] = async ({ conversationId, messageId, ord, pages }) => {
    const file = store.files(messageId).find((item) => item.ord === ord);
    if (!file) throw new KodaError('blob.not_found');
    const check = guard(messageId, conversationId, file, {});
    check();
    const text = await docs.text(file, check, false, undefined, pages);
    check();
    return text;
  };
  return {
    parts,
    read,
    renderImages: store.renderImages,
    discardImages: store.discardImages,
    copy: store.copy,
    import: store.import,
    list: store.list,
    audio: store.audio,
    endTurn: transcripts.endTurn,
    attach(tx, principal, id, uploads, choices, runId) {
      store.attach(tx, principal, id, uploads, choices);
      if (choices?.size) transcripts.remember(tx, principal, id, store.files(id), choices, runId);
    },
    release(tx, id) {
      store.release(tx, id);
      tx.afterCommit(() => transcripts.release(id));
    },
  };
}
