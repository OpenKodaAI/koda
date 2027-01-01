import { useTranslation } from 'react-i18next';
import logo from '@/assets/koda.svg';
import type { StarterAgent } from '@/domain';
import { LookRow } from './LookRow';
import { StepFrame } from './StepFrame';
import { TeamLine } from './TeamLine';
import { WipeLeft } from './WipeLeft';

export interface WelcomeStepProps {
  starters: readonly StarterAgent[] | undefined;
  onNext: () => void;
}

/** Step 1: the app among its team, one line, and how it should look and speak. */
export function WelcomeStep({ starters, onNext }: WelcomeStepProps) {
  const { t } = useTranslation('onboarding');
  return (
    <StepFrame
      hero={
        <TeamLine
          key={starters ? 'team' : 'waiting'}
          team={starters ?? []}
          middle={<img src={logo} alt="Koda" className="size-24" />}
        />
      }
      title={t('welcome.title')}
      line={t('welcome.pitch')}
      primaryLabel={t('welcome.start')}
      onPrimary={onNext}
    >
      <LookRow />
      <WipeLeft />
    </StepFrame>
  );
}
