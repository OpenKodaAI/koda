import { ArrowLeft } from 'lucide-react';
import { motion } from 'motion/react';
import { useTranslation } from 'react-i18next';
import { Button, IconButton } from '@/design-system/primitives';
import { spring } from '@/design-system/tokens';
import { cn } from '@/shared/lib/cn';
import { platform } from '@/shared/lib/platform';
import { useReducedMotion } from '@/shared/preferences';
import { LAST_STEP, STEPS } from '../lib/onboarding-reducer';

export interface StepBarProps {
  step: number;
  onBack: () => void;
  /** Jump back to a visited step. */
  onGoto: (step: number) => void;
  onSkip: () => void;
  skipDisabled: boolean;
}

/** The way through: back on the left, how far along in the middle, Skip on the right. */
export function StepBar({ step, onBack, onGoto, onSkip, skipDisabled }: StepBarProps) {
  const { t } = useTranslation('onboarding');
  const reduced = useReducedMotion();
  return (
    // The window buttons of the system sit in a corner of this bar: both sides leave them room.
    <header
      className={cn(
        'relative z-10 grid h-14 shrink-0 grid-cols-[1fr_auto_1fr] items-center drag-region',
        platform === 'mac' ? 'px-20' : 'px-4 sm:px-37',
      )}
    >
      <div>
        {step > 0 ? (
          <IconButton label={t('common:actions.back')} className="no-drag" onClick={onBack}>
            <ArrowLeft strokeWidth={1.75} />
          </IconButton>
        ) : null}
      </div>
      <nav aria-label={t('progress')} className="flex items-center no-drag">
        {STEPS.map((id, index) => (
          <button
            key={id}
            type="button"
            disabled={index > step}
            aria-current={index === step ? 'step' : undefined}
            aria-label={t('stepOf', { current: index + 1, total: STEPS.length })}
            onClick={() => onGoto(index)}
            className="group flex h-6 items-center px-1 outline-none disabled:cursor-default"
          >
            <motion.span
              initial={false}
              animate={{ width: index === step ? 18 : 5, opacity: index === step ? 1 : 0.35 }}
              transition={reduced ? { duration: 0 } : spring.page}
              className="block h-1.25 rounded-full bg-fg group-focus-visible:ring-2 group-focus-visible:ring-ring"
            />
          </button>
        ))}
      </nav>
      <div className="flex justify-end">
        {step < LAST_STEP ? (
          <Button
            variant="ghost"
            size="sm"
            className="no-drag"
            disabled={skipDisabled}
            onClick={onSkip}
          >
            {t('skip')}
          </Button>
        ) : null}
      </div>
    </header>
  );
}
