import { cn } from '@/shared/lib/cn';
import { playedBars } from './audio';

export interface WaveformProps {
  bars: number[];
  position: number;
  duration: number;
  disabled?: boolean;
  onSeek: (seconds: number) => void;
  label: string;
  valueText: string;
}

/** Bars that fill as playback advances; an invisible range input on top makes it seekable. */
export function Waveform({
  bars,
  position,
  duration,
  onSeek,
  label,
  valueText,
  disabled,
}: WaveformProps) {
  const played = playedBars(bars.length, position, duration);
  return (
    <div className="relative flex h-8 w-full min-w-0 items-center justify-between gap-px">
      {bars.map((value, index) => (
        <span
          key={index}
          aria-hidden
          className={cn(
            'w-0.75 shrink-0 rounded-full transition-colors duration-(--duration-fast)',
            index < played ? 'bg-fg' : 'bg-fg-faint/50',
          )}
          style={{ height: `${Math.max(12, Math.round(value * 100))}%` }}
        />
      ))}
      <input
        type="range"
        disabled={disabled}
        min={0}
        max={duration}
        step={0.1}
        value={position}
        aria-label={label}
        aria-valuetext={valueText}
        onChange={(event) => onSeek(Number(event.target.value))}
        className="absolute inset-0 size-full cursor-pointer opacity-0"
      />
    </div>
  );
}
