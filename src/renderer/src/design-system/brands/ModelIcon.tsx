import type { ProviderBrand } from '@/domain';
import { brandLabel } from './labels';
import { Mark } from './Mark';
import { modelMarks, providerMarks } from './shell-marks';
import { modelFamily } from './model-family';

export interface ModelIconProps {
  /** Model id or API slug, e.g. `claude-opus-5-5`, `meta-llama/llama-4-maverick`. */
  model: string;
  /** Used when the model's family has no logo (or is unknown). */
  provider?: ProviderBrand;
  /** Pixels: 14, 16 (default), 20, 24 or 32. */
  size?: number;
  /** Accessible name; defaults to the family or provider name. `null` makes it decorative. */
  label?: string | null;
  /** Draw in the vendor's colours. Default: monochrome `currentColor`. */
  color?: boolean;
  className?: string;
}

/** Logo of a model's family (Claude, GPT, Gemini, Llama…), else its provider, else a monogram. */
export function ModelIcon({
  model,
  provider,
  size = 16,
  label,
  color = false,
  className,
}: ModelIconProps) {
  const family = modelFamily(model);
  const key = family ?? provider ?? model;
  const mark = family ? modelMarks[family] : provider ? providerMarks[provider] : undefined;
  const name = brandLabel(key);
  return (
    <Mark
      mark={mark}
      name={name}
      size={size}
      label={label === null ? undefined : (label ?? name)}
      color={color}
      className={className}
    />
  );
}
