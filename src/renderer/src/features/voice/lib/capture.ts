import { MAX_AUDIO_BYTES as AUDIO_LIMIT, MAX_AUDIO_MS as RECORDING_LIMIT_MS } from '@/services';

/** What Chromium records, and what the Safari of an older iPhone records. */
const RECORDING_TYPES = ['audio/webm;codecs=opus', 'audio/mp4'];
const WEBM = RECORDING_TYPES[0];
/** The sound is measured this often, also when the bars move less. */
const MEASURE_MS = 100;
export { AUDIO_LIMIT };
const BARS = 48;

export interface Recording {
  stop: () => void;
  seconds: number;
  levels: number[];
}

/** A recording that ended, as the recorder wrote it. */
export interface Sound {
  bytes: Uint8Array;
  /** The Core and every provider read WebM. Another container is decoded first. */
  webm: boolean;
  /** Not one sample moved: the microphone is off, or the system gives none of its sound. */
  silent: boolean;
}

const recordingType = () =>
  typeof MediaRecorder === 'undefined'
    ? undefined
    : RECORDING_TYPES.find((type) => MediaRecorder.isTypeSupported(type));

export function canCapture() {
  return (
    typeof navigator.mediaDevices?.getUserMedia === 'function' &&
    recordingType() !== undefined &&
    typeof AudioContext !== 'undefined'
  );
}

export function audioBytes(blob: Blob, signal: AbortSignal) {
  return new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error);
    reader.onabort = () => reject(new DOMException('Recording cancelled', 'AbortError'));
    signal.addEventListener('abort', () => reader.abort(), { once: true });
    reader.readAsArrayBuffer(blob);
  });
}

function capture(
  stream: MediaStream,
  signal: AbortSignal,
  levels: AnalyserNode,
  type: string,
  drawMs: number,
  update: (row: Recording) => void,
) {
  return new Promise<{ blob: Blob; silent: boolean }>((resolve, reject) => {
    const recorder = new MediaRecorder(stream, { mimeType: type });
    const parts: Blob[] = [];
    const samples = new Float32Array(levels.fftSize);
    let size = 0;
    let loudest: number | undefined;
    let drawn = 0;
    let high = 0;
    let bars = Array<number>(BARS).fill(0);
    let stopped = false;
    const start = Date.now();
    const stop = () => {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
      clearTimeout(limit);
      signal.removeEventListener('abort', cancel);
      if (recorder.state !== 'inactive') recorder.stop();
    };
    const cancel = () => {
      reject(new DOMException('Recording cancelled', 'AbortError'));
      stop();
    };
    const tick = () => {
      // Not the samples in bytes: they round a quiet microphone down to nothing.
      levels.getFloatTimeDomainData(samples);
      let peak = 0;
      for (const n of samples) peak = Math.max(peak, Math.min(1, Math.abs(n)));
      loudest = Math.max(loudest ?? 0, peak);
      high = Math.max(high, peak);
      const passed = Date.now() - start;
      if (passed - drawn < drawMs - MEASURE_MS / 2) return;
      bars = [...bars.slice(1), high];
      drawn = passed;
      high = 0;
      update({ stop, levels: bars, seconds: Math.floor(passed / 1000) });
    };
    recorder.addEventListener('dataavailable', ({ data }) => {
      size += data.size;
      if (size > AUDIO_LIMIT) {
        reject(new Error('voice.too_long'));
        stop();
        return;
      }
      parts.push(data);
    });
    recorder.addEventListener('error', () => {
      reject(new Error('voice.unavailable'));
      stop();
    });
    recorder.addEventListener('stop', () => {
      stop();
      if (!size) reject(new Error('voice.unavailable'));
      else resolve({ blob: new Blob(parts, { type }), silent: loudest === 0 });
    });
    recorder.start(1000);
    const timer = setInterval(tick, MEASURE_MS);
    const limit = setTimeout(stop, RECORDING_LIMIT_MS);
    signal.addEventListener('abort', cancel, { once: true });
    update({ stop, seconds: 0, levels: bars });
  });
}

/** Release microphone ownership before the recording goes to the transfer layer. */
export async function recordVoice(
  signal: AbortSignal,
  reduced: boolean,
  update: (row: Recording) => void,
): Promise<Sound> {
  const type = recordingType();
  if (!type) throw new Error('voice.unavailable');
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } });
  let context: AudioContext | undefined;
  let taken: { blob: Blob; silent: boolean };
  let measured: boolean;
  try {
    signal.throwIfAborted();
    context = new AudioContext();
    const levels = context.createAnalyser();
    levels.fftSize = 2048;
    context.createMediaStreamSource(stream).connect(levels);
    taken = await capture(stream, signal, levels, type, reduced ? 1000 : MEASURE_MS, update);
    // A browser can hold the measure back. Then a zero says nothing about the microphone.
    measured = context.state === 'running';
  } finally {
    stream.getTracks().forEach((track) => track.stop());
    await context?.close();
  }
  signal.throwIfAborted();
  return {
    bytes: await audioBytes(taken.blob, signal),
    webm: type === WEBM,
    silent: measured && taken.silent,
  };
}
