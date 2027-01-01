import { MAX_AUDIO_BYTES as AUDIO_LIMIT, MAX_AUDIO_MS as RECORDING_LIMIT_MS } from '@/services';

const RECORDING_MIME = 'audio/webm;codecs=opus';
export { AUDIO_LIMIT };
const BARS = 48;

export interface Recording {
  stop: () => void;
  seconds: number;
  levels: number[];
}

export function canCapture() {
  return (
    typeof navigator.mediaDevices?.getUserMedia === 'function' &&
    typeof MediaRecorder !== 'undefined' &&
    MediaRecorder.isTypeSupported(RECORDING_MIME) &&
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
  sampleMs: number,
  update: (row: Recording) => void,
) {
  return new Promise<Blob>((resolve, reject) => {
    const recorder = new MediaRecorder(stream, { mimeType: RECORDING_MIME });
    const parts: Blob[] = [];
    const samples = new Uint8Array(levels.fftSize);
    let size = 0;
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
      levels.getByteTimeDomainData(samples);
      let peak = 0;
      for (const n of samples) peak = Math.max(peak, Math.abs(n - 128) / 128);
      bars = [...bars.slice(1), peak];
      update({ stop, levels: bars, seconds: Math.floor((Date.now() - start) / 1000) });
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
      else resolve(new Blob(parts, { type: RECORDING_MIME }));
    });
    recorder.start(1000);
    const timer = setInterval(tick, sampleMs);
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
) {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } });
  let context: AudioContext | undefined;
  let blob: Blob;
  try {
    signal.throwIfAborted();
    context = new AudioContext();
    const levels = context.createAnalyser();
    levels.fftSize = 2048;
    context.createMediaStreamSource(stream).connect(levels);
    blob = await capture(stream, signal, levels, reduced ? 1000 : 100, update);
  } finally {
    stream.getTracks().forEach((track) => track.stop());
    await context?.close();
  }
  signal.throwIfAborted();
  return audioBytes(blob, signal);
}
