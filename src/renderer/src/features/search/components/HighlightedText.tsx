import { splitByRanges, type MatchRange } from '@/services';

export interface HighlightedTextProps {
  text: string;
  ranges: MatchRange[];
}

/** Title with matched characters in full-strength text and the rest secondary. */
export function HighlightedText({ text, ranges }: HighlightedTextProps) {
  if (!ranges.length) return <span className="text-fg">{text}</span>;
  return (
    <span className="text-fg-secondary">
      {splitByRanges(text, ranges).map((segment, index) =>
        segment.match ? (
          <mark key={index} className="bg-transparent font-medium text-fg">
            {segment.text}
          </mark>
        ) : (
          <span key={index}>{segment.text}</span>
        ),
      )}
    </span>
  );
}
