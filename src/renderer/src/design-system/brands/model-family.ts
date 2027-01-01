import type { ModelFamily } from './labels';

const patterns: [RegExp, ModelFamily][] = [
  [/^claude/, 'claude'],
  [/^(gpt|chatgpt|o\d)/, 'gpt'],
  [/^grok/, 'grok'],
  [/^gemini/, 'gemini'],
  [/^gemma/, 'gemma'],
  [/^(meta-)?llama/, 'llama'],
  [/^(qwen|qwq)/, 'qwen'],
  [/^deepseek/, 'deepseek'],
  [/^(mistral|codestral|ministral|devstral|magistral|pixtral)/, 'mistral'],
];

/**
 * Model family of a model id or API slug (`claude-opus-5-5`, `meta-llama/llama-4-maverick`,
 * `qwen3-coder:32b`). Router prefixes (`vendor/`) are ignored. `undefined` when unknown.
 */
export function modelFamily(model: string): ModelFamily | undefined {
  const name = model.toLowerCase().split('/').pop() ?? '';
  return patterns.find(([pattern]) => pattern.test(name))?.[1];
}
