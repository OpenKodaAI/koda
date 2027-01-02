import { RATE } from './protocol';

/** The samples of a WAV file with 16-bit PCM in mono at 16 kHz, which is all that a client sends. */
export function samplesOf(wav: Uint8Array): Float32Array {
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  const tag = (at: number) => String.fromCharCode(...wav.subarray(at, at + 4));
  if (wav.byteLength < 44 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('not wav');
  let known = false;
  for (let at = 12; at + 8 <= wav.byteLength;) {
    const size = view.getUint32(at + 4, true);
    const from = at + 8;
    if (from + size > wav.byteLength) break;
    if (tag(at) === 'fmt ' && size >= 16)
      known =
        view.getUint16(from, true) === 1 &&
        view.getUint16(from + 2, true) === 1 &&
        view.getUint32(from + 4, true) === RATE &&
        view.getUint16(from + 14, true) === 16;
    if (tag(at) === 'data') {
      if (!known) break;
      const samples = new Float32Array(size >> 1);
      for (let i = 0; i < samples.length; i += 1)
        samples[i] = view.getInt16(from + i * 2, true) / 32_768;
      return samples;
    }
    at = from + size + (size % 2);
  }
  throw new Error('wav format');
}

const WINDOW = RATE / 10;
/** Quieter than a whisper next to the microphone: about -54 dBFS in the loudest tenth of a second. */
const QUIET = 0.002;

/** A model of speech makes words out of silence ("you", "Obrigado."), so it never gets any. */
export function holdsSound(samples: Float32Array) {
  for (let at = 0; at < samples.length; at += WINDOW) {
    const end = Math.min(at + WINDOW, samples.length);
    let sum = 0;
    for (let i = at; i < end; i += 1) sum += (samples[i] ?? 0) ** 2;
    if (Math.sqrt(sum / (end - at)) > QUIET) return true;
  }
  return false;
}
