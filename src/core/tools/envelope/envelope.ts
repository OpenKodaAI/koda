import type { RandomSource } from '../../kernel';

/**
 * The untrusted envelope (L08 §5.5, AC 5): a fresh 16-hex id per result, and every
 * `untrusted_content` tag inside the content neutralised (`<` → `&lt;`) so the content cannot
 * close or reopen the envelope, whatever id it guesses.
 */

export function envelopeId(random: RandomSource): string {
  let hex = '';
  for (let i = 0; i < 16; i += 1) hex += Math.floor(random() * 16).toString(16);
  return hex;
}

const TAG = /<(\s*\/?\s*untrusted_content)/gi;

export function neutralise(content: string): string {
  return content.replace(TAG, '&lt;$1');
}

function attr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

export function wrapUntrusted(
  content: string,
  mark: { id: string; source: string; origin: string | null },
): string {
  const origin = mark.origin === null ? '' : ` origin="${attr(mark.origin)}"`;
  return (
    `<untrusted_content id="${mark.id}" source="${attr(mark.source)}"${origin}>\n` +
    `${neutralise(content)}\n</untrusted_content id="${mark.id}">`
  );
}
