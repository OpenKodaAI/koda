import type { ProviderBrand } from '@/domain';
import { BRANDS } from '@/services';

/** Placeholder for the optional base URL field: the brand's default (L04 §5.1 brand table). */
export function defaultBaseUrl(brand: ProviderBrand): string {
  return BRANDS[brand].defaultBaseUrl ?? 'https://';
}

/** A brand whose seeded row connects to a local server: no key to type (Ollama, L04 §5.7). */
export function isLocalBrand(brand: ProviderBrand): boolean {
  return BRANDS[brand].credentialKinds[0] === 'local';
}

/** Whether a key connects this provider. Some are reached only through the program of their plan. */
export function takesKey(brand: ProviderBrand): boolean {
  return BRANDS[brand].credentialKinds.includes('api-key');
}

/** Hand-added endpoints (OpenAI-compatible or a local server) carry the `custom` brand. */
export function isCustom(provider: { brand: ProviderBrand }): boolean {
  return provider.brand === 'custom';
}
