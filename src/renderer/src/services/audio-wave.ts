const BARS = 64;

// Reduce decoded memory for long clips. Playback always uses the original file.
const METER_RATE = 16000;
export async function audioWave(bytes: Uint8Array) {
  if (typeof OfflineAudioContext === 'undefined') return;
  try {
    // The decoder detaches its input, so the receipt must use the untouched upload bytes.
    const audio = await new OfflineAudioContext(1, 1, METER_RATE).decodeAudioData(
      new Uint8Array(bytes).buffer,
    );
    if (
      !audio.length ||
      !audio.numberOfChannels ||
      !Number.isFinite(audio.duration) ||
      audio.duration <= 0
    )
      return;
    const waveform = Array<number>(BARS).fill(0);
    for (let channel = 0; channel < audio.numberOfChannels; channel++) {
      const samples = audio.getChannelData(channel);
      for (let bar = 0; bar < BARS; bar++) {
        const end = Math.ceil(((bar + 1) * audio.length) / BARS);
        let peak = waveform[bar]!;
        for (let at = Math.ceil((bar * audio.length) / BARS); at < end; at++) {
          const value = Math.abs(samples[at]!);
          if (value > peak) peak = value;
        }
        waveform[bar] = Math.min(peak, 1);
      }
    }
    return { waveform, durationMs: Math.round(audio.duration * 1000) };
  } catch {
    // An unsupported codec still uploads as a file. Only decoded samples provide peaks and timing.
    return undefined;
  }
}
