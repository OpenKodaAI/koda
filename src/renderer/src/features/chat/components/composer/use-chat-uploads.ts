import { useLayoutEffect, useRef, useState } from 'react';
import { coreEntityId, coreModelId, KODA_TARGET, useDataLayer, useQuery } from '@/services';
import { chatUploads, EMPTY_UPLOADS, useChatStore, attachmentWarning } from '../model';
import { useChat } from '../chat-context';

export function useVoiceCapabilities() {
  const { lead } = useChat();
  const agentId = lead ? (coreEntityId('agt', lead.id) as `agt_${string}`) : undefined;
  const result = useQuery('voice.capabilities', agentId ? { agentId } : {});
  return { ...result, agentId };
}

export function useChatUploads() {
  const { conversation, providers } = useChat();
  const modelId = useChatStore((s) => s.chats[conversation.id]?.composer.modelId);
  const layer = useDataLayer();
  const [state, setState] = useState(EMPTY_UPLOADS);
  const queue = useRef<ReturnType<typeof chatUploads> | null>(null);
  const sessionId = useChatStore(
    (state) => state.chats[conversation.id]?.transcript.cursor?.sessionId,
  );
  useLayoutEffect(() => {
    const controller = chatUploads(layer, setState);
    queue.current = controller;

    return () => {
      controller.close();
      queue.current = null;
    };
  }, [layer, conversation.id]);
  useLayoutEffect(() => {
    queue.current?.changeSession(sessionId);
  }, [sessionId, layer, conversation.id]);
  const { data: profile, status } = useQuery(
    'providers.profile',
    { modelId: coreModelId(modelId ?? '') },
    { enabled: !!modelId && !!state.rows.length },
  );
  const { data: voice } = useVoiceCapabilities();
  const via = voice?.via;
  const destination = via && voice.dictation ? via.providerId + ':' + via.model : undefined;
  const provider = via && providers.find((p) => coreEntityId('prv', p.id) === via.providerId)?.name;
  const [selected, setSelected] = useState<string[]>([]);
  // Consent applies to this recording, this chat model and this exact destination.
  const contextKey = JSON.stringify([modelId, destination]);
  const [prior, setPrior] = useState(contextKey);
  if (prior !== contextKey) {
    setPrior(contextKey);
    setSelected([]);
  }
  const rows = state.rows.map((row) => {
    const warning = row.receipt ? attachmentWarning(row.file, profile) : undefined;
    const receipt = row.receipt;
    if (!destination || warning !== 'audio' || !receipt) return { ...row, warning };
    const checked = selected.includes(receipt.uploadId);
    return {
      ...row,
      warning,
      choice: {
        provider: provider ?? destination,
        checked,
        toggle: () =>
          setSelected((items) =>
            checked ? items.filter((id) => id !== receipt.uploadId) : [...items, receipt.uploadId],
          ),
      },
    };
  });
  const transcriptions = destination
    ? rows.flatMap((row) =>
        'choice' in row && row.choice.checked && row.receipt
          ? [{ uploadId: row.receipt.uploadId, modelId: destination }]
          : [],
      )
    : [];
  return {
    ...state,
    sessionId,
    rows,
    transcriptions,
    queue,
    ready:
      !state.sending &&
      !state.picking &&
      rows.every((row) => !!row.receipt) &&
      !(rows.length && modelId && status === 'loading'),
    attach: (files: readonly File[]) => queue.current?.add(files),
    drop: (files: readonly File[]) =>
      KODA_TARGET === 'desktop' ? void queue.current?.native(files) : queue.current?.add(files),
    pick: () => void queue.current?.native(),
    retry: (id: number) => queue.current?.retry(id),
    remove: (id: number) => queue.current?.remove(id),
  };
}
export type ChatUploads = ReturnType<typeof useChatUploads>;
