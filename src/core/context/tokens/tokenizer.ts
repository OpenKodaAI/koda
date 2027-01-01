import { countTokens, decode, encode } from '../../kernel';

/**
 * The local token count (L07 §5.3): o200k BPE (`gpt-tokenizer`, pure JS, on the Core thread). Text
 * that looks like a special token (`<|endoftext|>`) is counted as plain text, never refused: user
 * and tool text is data.
 */
const AS_TEXT = { disallowedSpecial: new Set<string>() };

export function o200kCount(text: string): number {
  if (text.length === 0) return 0;
  return countTokens(text, AS_TEXT);
}

/** The longest prefix of `text` within `maxTokens` o200k tokens; `truncated` when it was cut. */
export function truncateToTokens(
  text: string,
  maxTokens: number,
): { text: string; truncated: boolean } {
  const tokens = encode(text, AS_TEXT);
  if (tokens.length <= maxTokens) return { text, truncated: false };
  return { text: decode(tokens.slice(0, Math.max(0, maxTokens))), truncated: true };
}
