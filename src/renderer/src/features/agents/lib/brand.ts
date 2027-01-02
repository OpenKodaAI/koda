import type { ProviderBrand } from '@/domain';

const brands: readonly ProviderBrand[] = [
  'anthropic',
  'openai',
  'google',
  'xai',
  'openrouter',
  'ollama',
  'mistral',
  'deepseek',
  'copilot',
  'kimi',
  'minimax',
  'qwen',
  'opencode',
  'custom',
];

/** A provider id as a logo key, when it names a known provider. */
export function providerBrand(id: string): ProviderBrand | undefined {
  return (brands as readonly string[]).includes(id) ? (id as ProviderBrand) : undefined;
}
