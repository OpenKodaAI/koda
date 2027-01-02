/** What the speech model of the computer hears (L14 §5.5.1). */
const RATE = 16_000;
const HEADER = 44;

/** Samples between -1 and 1 as a WAV file: mono, 16 bit. */
export function encodeWav(samples: Float32Array): Uint8Array {
  const bytes = new Uint8Array(HEADER + samples.length * 2);
  const view = new DataView(bytes.buffer);
  const tag = (at: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) view.setUint8(at + i, text.charCodeAt(i));
  };
  tag(0, 'RIFF');
  view.setUint32(4, HEADER - 8 + samples.length * 2, true);
  tag(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, RATE, true);
  view.setUint32(28, RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  tag(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i += 1) {
    const value = Math.max(-1, Math.min(1, samples[i] ?? 0));
    view.setInt16(HEADER + i * 2, Math.round(value * 32_767), true);
  }
  return bytes;
}

/** Decodes a recording where it was made, because the Core has no decoder for it. */
export async function toWav(recording: Uint8Array): Promise<Uint8Array> {
  // The decoder brings every rate to the one of its context, and detaches what it reads.
  const sound = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(
    new Uint8Array(recording).buffer,
  );
  const channels = Array.from({ length: sound.numberOfChannels }, (_, i) =>
    sound.getChannelData(i),
  );
  const mono = new Float32Array(sound.length);
  for (const channel of channels)
    for (let i = 0; i < mono.length; i += 1)
      mono[i] = (mono[i] ?? 0) + (channel[i] ?? 0) / channels.length;
  return encodeWav(mono);
}
