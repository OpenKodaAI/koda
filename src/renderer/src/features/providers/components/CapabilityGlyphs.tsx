import { AudioLines, CodeXml, Eye, Lightbulb, Wrench, Zap, type LucideIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Tooltip } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { capabilities, type Capability } from '../lib/models';

export const capabilityIcons: Record<Capability, LucideIcon> = {
  vision: Eye,
  tools: Wrench,
  reasoning: Lightbulb,
  audio: AudioLines,
  code: CodeXml,
  fast: Zap,
};

export interface CapabilityGlyphsProps {
  value: Capability[];
  className?: string;
}

/** The capabilities a model has, as small quiet icons with tooltips (in a fixed order). */
export function CapabilityGlyphs({ value, className }: CapabilityGlyphsProps) {
  const { t } = useTranslation('providers');
  const list = capabilities.filter((item) => value.includes(item));
  if (list.length === 0) return null;
  return (
    <span className={cn('inline-flex items-center', className)}>
      {list.map((capability) => {
        const Icon = capabilityIcons[capability];
        const label = t(`capability.${capability}`);
        return (
          <Tooltip key={capability} content={label}>
            <span
              role="img"
              aria-label={label}
              className="inline-flex size-6 items-center justify-center rounded-sm text-fg-muted hover:text-fg"
            >
              <Icon strokeWidth={1.75} className="size-3.5" />
            </span>
          </Tooltip>
        );
      })}
    </span>
  );
}
