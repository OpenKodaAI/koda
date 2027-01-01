import { useEffect, useState, useRef } from 'react';
import { useReducedMotion } from '@/shared/preferences';
import { createUpload, runCommand, useDataLayer, type PendingUpload } from '@/services';
import { canCapture, recordVoice, type Recording } from '../model';
import { useVoiceCapabilities } from './use-chat-uploads';

type Attempt = {
  controller: AbortController;
  upload?: PendingUpload;
  via?: string;
  accepted?: boolean;
};
type Progress = 'request' | 'transcribe' | 'failed' | 'microphone' | 'tooLong';
function abandon(attempt?: Attempt) {
  if (!attempt) return;
  attempt.controller.abort();
  if (!attempt.accepted) void attempt.upload?.cancel().catch(() => undefined);
}

export function useDictation(insert: (text: string) => void) {
  const layer = useDataLayer();
  const reduced = useReducedMotion();
  const { agentId, data } = useVoiceCapabilities();
  const available = data?.dictation === true;
  const via = data?.via && data.via.providerId + ':' + data.via.model;
  const active = useRef<Attempt | undefined>(undefined);
  const [recording, setRecording] = useState<Recording>();
  const [recordingVia, setRecordingVia] = useState<string>();
  const [status, setStatus] = useState<Progress>();
  useEffect(
    () => () => {
      abandon(active.current);
      active.current = undefined;
    },
    [],
  );
  const reset = () => {
    active.current = undefined;
    setRecording(undefined);
    setStatus(undefined);
  };
  const cancel = () => {
    const attempt = active.current;
    reset();
    abandon(attempt);
  };
  const transcribe = async (attempt: Attempt) => {
    if (!attempt.upload || attempt.accepted) return;
    setRecording(undefined);
    setStatus('transcribe');
    try {
      const upload = await attempt.upload.run();
      if (active.current !== attempt) return;
      const result = await runCommand('voice.transcribe', {
        upload,
        ...(agentId ? { agentId } : {}),
      });
      attempt.accepted = true;
      if (active.current !== attempt) return;
      reset();
      insert(result.text);
    } catch {
      if (active.current === attempt) setStatus('failed');
    }
  };
  const start = async () => {
    if (!available || !canCapture() || active.current) return;
    const controller = new AbortController();
    const attempt: Attempt = { controller, via };
    active.current = attempt;
    setRecordingVia(via);
    setStatus('request');
    try {
      const bytes = await recordVoice(controller.signal, reduced, (value) => {
        if (active.current === attempt) {
          setRecording(value);
          setStatus(undefined);
        }
      });
      if (active.current !== attempt) return;
      attempt.upload = createUpload(layer, { name: 'dictation.webm', bytes });
      await transcribe(attempt);
    } catch (error) {
      if (active.current !== attempt) return;
      reset();
      setStatus(
        error instanceof Error && error.message === 'voice.too_long' ? 'tooLong' : 'microphone',
      );
    }
  };
  const retry = () => {
    const attempt = active.current;
    if (attempt?.via === via && attempt && available && status === 'failed')
      void transcribe(attempt);
  };
  const retryable = available && status === 'failed' && recordingVia === via;
  return {
    recording,
    status,
    cancel,
    retry,
    retryable,
    available,
    supported: canCapture(),
    busy: !!recording || status === 'request' || status === 'transcribe' || status === 'failed',
    toggle: () => (recording ? recording.stop() : void start()),
  };
}
export type Dictation = ReturnType<typeof useDictation>;
