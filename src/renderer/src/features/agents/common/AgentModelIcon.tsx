import { ModelIcon } from '@/design-system/brands';
import { providerBrand } from '../lib/brand';

export interface AgentModelIconProps {
  modelId: string;
  providerId: string;
  size?: number;
  className?: string;
}

/** The model's real logo (family, else provider), decorative: the model name sits next to it. */
export function AgentModelIcon({ modelId, providerId, size = 14, className }: AgentModelIconProps) {
  return (
    <ModelIcon
      model={modelId}
      provider={providerBrand(providerId)}
      size={size}
      label={null}
      color
      className={className}
    />
  );
}
