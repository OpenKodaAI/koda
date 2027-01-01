import * as z from 'zod';
import { KodaError } from '../kernel';
import type { Principal } from '@koda/contracts/principal';
import type { AppendTranscript, VoiceProvider } from './voice-ports';
import type { FileRow, Location } from './attachment-store';
import type { UploadResources } from './resources';
import type { WriteTx } from '../db';
import type { AdaptOptions } from './ports';
import type { Derivatives } from './derivatives';
import { decodeFlags } from './receipts';
import { MAX_AUDIO_BYTES, MAX_AUDIO_MS } from './media-schema';
import { readBlob } from './source';
import { recordingIndex } from './owner-queries';

interface Choice {
  runId: string;
  messageId: string;
  blobId: string;
  principal: Principal;
  target: string;
}
interface Request {
  file: FileRow;
  messageId: string;
  location: Location;
  options: AdaptOptions;
  check: () => void;
  signal: AbortSignal | undefined;
}

export function audioAllowed(file: { sizeBytes: number; durationMs?: number | null | undefined }) {
  return file.sizeBytes <= MAX_AUDIO_BYTES && !!file.durationMs && file.durationMs <= MAX_AUDIO_MS;
}

function matches(
  choice: Choice | undefined,
  target: string,
  file: FileRow,
  options: AdaptOptions,
  principal: Principal,
) {
  return (
    choice?.target === target &&
    choice.blobId === file.blobId &&
    choice.runId === options.runId &&
    choice.principal === principal
  );
}
export function createTranscripts(
  deps: UploadResources,
  cache: Derivatives,
  provider: VoiceProvider,
  appendTranscript: AppendTranscript,
) {
  const audioIndex = deps.db.conn.prepare(recordingIndex).pluck();
  const active = new Map<string, Choice>();
  function remember(
    tx: WriteTx,
    principal: Principal,
    messageId: string,
    files: FileRow[],
    choices: ReadonlyMap<number, string>,
    runId?: string,
  ) {
    if (!runId || !choices || principal === 'system') return;
    for (const [ord, target] of choices) {
      const file = files[ord];
      if (!file) throw new KodaError('rpc.invalid_input');
      const item = { principal, messageId, runId, blobId: file.blobId, target };
      tx.afterCommit(() => active.set(messageId + ':' + ord, item));
    }
  }
  function forget(matches: (choice: Choice) => boolean) {
    for (const [key, value] of active) if (matches(value)) active.delete(key);
  }
  async function transcript(request: Request): Promise<string | undefined> {
    const { file, location, messageId, options, check, signal } = request;
    if (!audioAllowed(file) || location.bridge || decodeFlags(file.flags).bridgeVoice) return;
    const agentId = location.agentId ?? undefined;
    const target = provider.paths(agentId).transcription;
    if (!target) return;
    const key = messageId + ':' + file.ord;
    const choice = active.get(key);
    const selected = decodeFlags(file.flags).transcribeWith === target;
    const principal = options.principal ?? 'local-desktop';
    const explicit = selected && matches(choice, target, file, options, principal);
    const automatic = () =>
      !!options.modelId && provider.isReachable(options.modelId, target, location.agentId);
    const variant = {
      source: file.blobId,
      kind: 'transcript' as const,
      params: target + ':' + key,
    };
    // Stored flags are a record of a decision. They can only select a result already cached
    // for this exact message and ordinal. A new external call requires live, single-use consent.
    if (!automatic() && !explicit) return selected ? cache.cachedText(variant, check) : undefined;
    return cache.text(
      variant,
      async () => {
        const audio = await readBlob(deps, file.blobId, MAX_AUDIO_BYTES);
        check();
        if (provider.paths(agentId).transcription !== target)
          throw new KodaError('voice.unavailable');
        if (!automatic() && (!explicit || active.get(key) !== choice))
          throw new KodaError('voice.unavailable');
        active.delete(key);
        const value = await provider.transcribe({
          purpose: 'transcription',
          modelId: target,
          principal,
          agentId,
          conversationId: location.conversationId,
          audio,
          mime: file.mime,
          signal,
        });
        return z.string().max(65536).parse(value);
      },
      check,
      (tx, text) => {
        const index = audioIndex.get(messageId, file.ord, file.blobId);
        appendTranscript(
          tx,
          messageId,
          file.ord,
          file.blobId,
          text,
          typeof index === 'number' ? index : undefined,
        );
      },
    );
  }
  return {
    transcript,
    remember,
    release: (messageId: string) => forget((c) => c.messageId === messageId),
    endTurn: (runId: string) => forget((c) => c.runId === runId),
  };
}
