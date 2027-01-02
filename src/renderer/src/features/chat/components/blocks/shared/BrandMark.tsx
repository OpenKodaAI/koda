import { BrandIcon, ProviderIcon } from '@/design-system/brands';
import type { ProviderBrand } from '@/domain';

const providers: readonly ProviderBrand[] = [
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

export function isProviderBrand(brand: string): brand is ProviderBrand {
  return (providers as readonly string[]).includes(brand);
}

export interface BrandMarkProps {
  /** A provider brand (`anthropic`) or an integration key (`github`). */
  brand: string;
  size?: number;
  color?: boolean;
  label?: string | null;
  className?: string;
}

/** The real logo for any brand key a block may carry: providers and integrations alike. */
export function BrandMark({ brand, size = 16, color, label = null, className }: BrandMarkProps) {
  return isProviderBrand(brand) ? (
    <ProviderIcon brand={brand} size={size} color={color} label={label} className={className} />
  ) : (
    <BrandIcon brand={brand} size={size} color={color} label={label} className={className} />
  );
}
