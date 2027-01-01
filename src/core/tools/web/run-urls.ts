export {
  createRunUrls,
  normaliseUrl,
  urlHash,
  type RunUrlSource,
  type RunUrls,
} from '../../guardrails';

/** URLs in a person's message, excluding trailing sentence punctuation. */
export function extractUrls(text: string, limit = Number.POSITIVE_INFINITY): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(/\bhttps?:\/\/[^\s<>"'`]+/gi)) {
    found.add(match[0].replace(/[.,;:!?)\]}>]+$/, ''));
    if (found.size >= limit) break;
  }
  return [...found];
}
