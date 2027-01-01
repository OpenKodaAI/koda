import { normalize } from '../lib/settings-index';

export interface HighlightProps {
  text: string;
  query: string;
}

/** Wraps each occurrence of the query's words in a soft mark (accent-insensitive). */
export function Highlight({ text, query }: HighlightProps) {
  const words = normalize(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return <>{text}</>;
  // normalize() keeps one char per char for Latin text, so indexes line up with the original.
  const plain = normalize(text);
  const marks = new Array<boolean>(text.length).fill(false);
  for (const word of words) {
    let at = plain.indexOf(word);
    while (at !== -1) {
      for (let i = at; i < at + word.length; i++) marks[i] = true;
      at = plain.indexOf(word, at + word.length);
    }
  }
  const parts: { text: string; mark: boolean }[] = [];
  for (let i = 0; i < text.length; i++) {
    const last = parts.at(-1);
    if (last && last.mark === marks[i]) last.text += text[i];
    else parts.push({ text: text[i]!, mark: marks[i]! });
  }
  return (
    <>
      {parts.map((part, i) =>
        part.mark ? (
          <mark key={i} className="rounded-xs bg-warning-soft text-fg">
            {part.text}
          </mark>
        ) : (
          part.text
        ),
      )}
    </>
  );
}
