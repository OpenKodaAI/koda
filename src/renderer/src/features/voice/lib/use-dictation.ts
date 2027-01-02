import { useEffect, useRef, useState } from 'react';
import { useReducedMotion } from '@/shared/preferences';
import {
  createUpload,
  runCommand,
  useDataLayer,
  useQuery,
  type OutputOf,
  type PendingUpload,
} from '@/services';
import { canCapture, recordVoice, type Recording } from './capture';
import { askForMicrophone, permissionPlace, problemOf, type MicrophoneProblem } from './microphone';
import { stopReading } from './read-aloud';
import { toWav } from './wav';

type Route = OutputOf<'voice.capabilities'>['route'];
type Attempt = {
  controller: AbortController;
  upload?: PendingUpload;
  way: string;
  accepted?: boolean;
};
/** What stands over the message box while nothing is being recorded. */
export type DictationStatus =
  'request' | 'transcribe' | 'failed' | 'tooLong' | 'silent' | 'nothing' | MicrophoneProblem;

const wayOf = (route: Route) =>
  route && (route.kind === 'local' ? 'local' : route.providerId + ':' + route.model);

function abandon(attempt?: Attempt) {
  if (!attempt) return;
  attempt.controller.abort();
  if (!attempt.accepted) void attempt.upload?.cancel().catch(() => undefined);
}

/** L14 §5.5: records, transcribes and hands over the words. `agentId` is who the words are for. */
export function useDictation(insert: (text: string) => void, agentId?: `agt_${string}`) {
  const layer = useDataLayer();
  const reduced = useReducedMotion();
  const { data } = useQuery('voice.capabilities', agentId ? { agentId } : {});
  const way = wayOf(data?.route);
  const available = way !== undefined;
  const active = useRef<Attempt | undefined>(undefined);
  const [recording, setRecording] = useState<Recording>();
  const [recordingWay, setRecordingWay] = useState<string>();
  const [status, setStatus] = useState<DictationStatus>();
  useEffect(
    () => () => {
      abandon(active.current);
      active.current = undefined;
    },
    [],
  );
  const end = (next?: DictationStatus) => {
    active.current = undefined;
    setRecording(undefined);
    setStatus(next);
  };
  const cancel = () => {
    const attempt = active.current;
    end();
    abandon(attempt);
  };
  const transcribe = async (attempt: Attempt) => {
    if (!attempt.upload || attempt.accepted) return;
    setRecording(undefined);
    setStatus('transcribe');
    try {
      const upload = await attempt.upload.run();
      if (active.current !== attempt) return;
      const result = await runCommand(
        'voice.transcribe',
        { upload, ...(agentId ? { agentId } : {}) },
        // The bar over the message box says it, with the way to try again.
        { handled: ['voice.unavailable'] },
      );
      attempt.accepted = true;
      if (active.current !== attempt) return;
      const text = result.text.trim();
      end(text ? undefined : 'nothing');
      if (text) insert(text);
    } catch {
      if (active.current === attempt) setStatus('failed');
    }
  };
  const record = async (attempt: Attempt) => {
    const problem = await askForMicrophone(layer.target);
    if (active.current !== attempt) return;
    if (problem) return end(problem);
    const sound = await recordVoice(attempt.controller.signal, reduced, (value) => {
      if (active.current !== attempt) return;
      setRecording(value);
      setStatus(undefined);
    });
    if (active.current !== attempt) return;
    if (sound.silent) return end('silent');
    setRecording(undefined);
    setStatus('transcribe');
    const plain = sound.webm && attempt.way !== 'local';
    const bytes = plain ? sound.bytes : await toWav(sound.bytes);
    if (active.current !== attempt) return;
    attempt.upload = createUpload(layer, {
      name: plain ? 'dictation.webm' : 'dictation.wav',
      bytes,
    });
    await transcribe(attempt);
  };
  const start = async () => {
    if (!way || !canCapture() || active.current) return;
    const attempt: Attempt = { controller: new AbortController(), way };
    active.current = attempt;
    setRecordingWay(way);
    setStatus('request');
    // The microphone would hear it.
    stopReading();
    try {
      await record(attempt);
    } catch (error) {
      if (active.current !== attempt) return;
      const tooLong = error instanceof Error && error.message === 'voice.too_long';
      end(tooLong ? 'tooLong' : problemOf(error));
    }
  };
  const retryable = available && status === 'failed' && recordingWay === way;
  return {
    recording,
    status,
    cancel,
    retry: () => {
      if (retryable && active.current) void transcribe(active.current);
    },
    retryable,
    available,
    supported: canCapture(),
    place: permissionPlace(layer.target),
    busy: !!recording || status === 'request' || status === 'transcribe' || status === 'failed',
    start: () => void start(),
    toggle: () => (recording ? recording.stop() : void start()),
  };
}
export type Dictation = ReturnType<typeof useDictation>;
