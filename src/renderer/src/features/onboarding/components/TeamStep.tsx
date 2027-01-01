import { useTranslation } from 'react-i18next';
import { MascotLoader } from '@/design-system/mascots';
import type { StarterAgent } from '@/domain';
import { StarterCard } from './StarterCard';
import { StepFrame } from './StepFrame';
import { WipeLeft } from './WipeLeft';

export interface TeamStepProps {
  starters: readonly StarterAgent[] | undefined;
  selected: readonly string[];
  onToggle: (id: string) => void;
  onNext: () => void;
}

const SHOWN = 6;

/** Step 1: the team is the welcome. Three are awake; a press wakes one or lets it sleep. */
export function TeamStep({ starters, selected, onToggle, onNext }: TeamStepProps) {
  const { t } = useTranslation('onboarding');
  return (
    <StepFrame
      title={t('team.title')}
      line={t('team.line')}
      primaryLabel={
        selected.length ? t('team.continue', { count: selected.length }) : t('team.skip')
      }
      onPrimary={onNext}
    >
      {starters ? (
        <div className="grid w-full max-w-lg grid-cols-3 gap-x-2 gap-y-1">
          {starters.slice(0, SHOWN).map((starter) => (
            <StarterCard
              key={starter.id}
              starter={starter}
              selected={selected.includes(starter.id)}
              onToggle={() => onToggle(starter.id)}
            />
          ))}
        </div>
      ) : (
        <MascotLoader variant="inline" className="py-8" />
      )}
      <WipeLeft />
    </StepFrame>
  );
}
