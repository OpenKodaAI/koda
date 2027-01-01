/** Seconds → "m:ss" (or "h:mm:ss" past an hour). */
export function formatAudioTime(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(s / 3600);
  const minutes = Math.floor((s % 3600) / 60);
  const seconds = String(s % 60).padStart(2, '0');
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, '0')}:${seconds}`
    : `${minutes}:${seconds}`;
}

export const SPEEDS = [1, 1.5, 2] as const;
export type Speed = (typeof SPEEDS)[number];

export function nextSpeed(speed: Speed): Speed {
  return SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length]!;
}

/** Number of waveform bars at or before the playhead. */
export function playedBars(bars: number, position: number, duration: number): number {
  if (duration <= 0) return 0;
  return Math.round((Math.min(position, duration) / duration) * bars);
}

/** Speech has an exact transcript and no per-word timing. Use one cue for the full clip. */
export function audioCaptions(transcript: string | undefined, duration: number) {
  if (!transcript || !(duration > 0)) return;
  const total = Math.ceil(duration * 1000);
  const digits = (n: number) => String(n).padStart(2, '0');
  const h = digits(Math.floor(total / 3600000));
  const m = digits(Math.floor(total / 60000) % 60);
  const s = digits(Math.floor(total / 1000) % 60);
  const ms = String(total % 1000).padStart(3, '0');
  const text = transcript
    .replace(/\p{Surrogate}/gu, '\uFFFD')
    .replace(/\s+/g, ' ')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
  return (
    'data:text/vtt;charset=utf-8,' +
    encodeURIComponent(`WEBVTT\n\n00:00:00.000 --> ${h}:${m}:${s}.${ms}\n${text}\n`)
  );
}
