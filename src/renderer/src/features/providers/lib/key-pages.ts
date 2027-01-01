import type { ProviderBrand } from '@/domain';

/** Where each vendor makes and lists its keys. Looked up on 31 December 2026. */
export const KEY_PAGES: Partial<Record<ProviderBrand, string>> = {
  anthropic: 'https://platform.claude.com/settings/keys',
  openai: 'https://platform.openai.com/api-keys',
  google: 'https://aistudio.google.com/api-keys',
  xai: 'https://console.x.ai/team/default/api-keys',
  openrouter: 'https://openrouter.ai/settings/keys',
  mistral: 'https://console.mistral.ai/api-keys',
  deepseek: 'https://platform.deepseek.com/api_keys',
};
