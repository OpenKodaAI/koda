import { motion } from 'motion/react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ProviderIcon } from '@/design-system/brands';
import { Spinner, Tick } from '@/design-system/primitives';
import { listItem, useVariants } from '@/design-system/motion';
import type { ProviderBrand } from '@/domain';

export interface SourceRowProps {
  brand: ProviderBrand;
  name: string;
  detail: string;
  /** `found`: a press puts it to work. `connected`: it works. */
  state: 'found' | 'busy' | 'connected';
  /** What a press does, when it is more than to use it. */
  action?: string;
  disabled?: boolean;
  onUse?: () => void;
}

/** Something the team can think with: its mark, its name and a tick once it works. */
export function SourceRow({ brand, name, detail, state, action, disabled, onUse }: SourceRowProps) {
  const { t } = useTranslation('onboarding');
  const variants = useVariants(listItem);
  const body = (trailing: ReactNode) => (
    <>
      <ProviderIcon brand={brand} size={26} label={null} color className="shrink-0" />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="text-md truncate font-medium text-fg">{name}</span>
        <span className="truncate text-sm text-fg-muted">{detail}</span>
      </span>
      {trailing}
    </>
  );
  const row = 'flex w-full items-center gap-3.5 rounded-xl px-3 py-2.5 text-left';
  return (
    <motion.li variants={variants}>
      {state === 'connected' ? (
        <div className={row}>
          {body(<Tick size={18} label={t('connect.works')} className="text-success" />)}
        </div>
      ) : (
        <button
          type="button"
          disabled={disabled || state === 'busy'}
          onClick={onUse}
          className={`group ${row} transition-colors duration-(--duration-fast) ease-out outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring`}
        >
          {body(
            state === 'busy' ? (
              <Spinner />
            ) : (
              <span className="shrink-0 rounded-full bg-control px-3 py-1 text-sm font-medium text-fg transition-colors duration-(--duration-fast) group-hover:bg-control-hover">
                {action ?? t('connect.use')}
              </span>
            ),
          )}
        </button>
      )}
    </motion.li>
  );
}
