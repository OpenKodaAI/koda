import { useTranslation } from 'react-i18next';
import logo from '@/assets/koda.svg';
import type { StarterAgent } from '@/domain';
import { Extras } from './Extras';
import { StepFrame } from './StepFrame';
import { TeamLine } from './TeamLine';

export interface ReadyStepProps {
  team: readonly StarterAgent[];
  onOpen: () => void;
}

/** Step 4: the chosen ones stand together and are glad. */
export function ReadyStep({ team, onOpen }: ReadyStepProps) {
  const { t } = useTranslation('onboarding');
  const alone = team.length === 0;
  return (
    <StepFrame
      hero={
        alone ? (
          <img src={logo} alt="Koda" className="size-28" />
        ) : (
          <TeamLine team={team} mood="success" />
        )
      }
      title={alone ? t('ready.titleAlone') : t('ready.title')}
      line={alone ? t('ready.descriptionAlone') : t('ready.description')}
      primaryLabel={t('ready.open')}
      onPrimary={onOpen}
    >
      <Extras />
    </StepFrame>
  );
}
