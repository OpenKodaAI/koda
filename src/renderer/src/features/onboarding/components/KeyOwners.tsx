import { motion } from 'motion/react';
import { useTranslation } from 'react-i18next';
import { brandLabel, ProviderIcon } from '@/design-system/brands';
import { Tooltip } from '@/design-system/primitives';
import { spring } from '@/design-system/tokens';
import type { ProviderBrand } from '@/domain';
import { takesKey } from '@/features/providers';
import { cn } from '@/shared/lib/cn';
import { useReducedMotion } from '@/shared/preferences';
import { VENDORS, type ProviderChoice } from '../lib/onboarding-reducer';

export interface KeyOwnersProps {
  chosen: ProviderChoice | null;
  /** The key could be anybody's: the marks light up and wait for an answer. */
  asking: boolean;
  /** Ollama was not found, so its mark offers to look again. */
  ollama: boolean;
  disabled: boolean;
  onChoose: (brand: ProviderBrand) => void;
}

/** Who the team can think with. The chosen one, or the owner of the key in the field, steps forward. */
export function KeyOwners({ chosen, asking, ollama, disabled, onChoose }: KeyOwnersProps) {
  const { t } = useTranslation('onboarding');
  const reduced = useReducedMotion();
  const all: readonly ProviderBrand[] = ollama ? [...VENDORS, 'ollama'] : VENDORS;
  const brands = asking ? all.filter(takesKey) : all;
  return (
    <div
      role="group"
      aria-label={t(asking ? 'connect.whose' : 'connect.vendors')}
      className="flex flex-wrap justify-center gap-1"
    >
      {brands.map((brand) => {
        const own = chosen === brand;
        return (
          <Tooltip key={brand} content={brandLabel(brand)}>
            <motion.button
              type="button"
              disabled={disabled}
              aria-label={brandLabel(brand)}
              aria-pressed={own}
              onClick={() => onChoose(brand)}
              animate={{ scale: own ? 1.15 : 1, opacity: own || asking || !chosen ? 1 : 0.35 }}
              transition={reduced ? { duration: 0 } : spring.control}
              className={cn(
                'flex size-control-xl items-center justify-center rounded-full outline-none',
                'transition-colors duration-(--duration-fast) ease-out hover:bg-control-hover',
                'focus-visible:ring-2 focus-visible:ring-ring',
                own || asking ? 'bg-control' : 'bg-transparent',
              )}
            >
              <ProviderIcon brand={brand} size={20} label={null} color />
            </motion.button>
          </Tooltip>
        );
      })}
    </div>
  );
}
