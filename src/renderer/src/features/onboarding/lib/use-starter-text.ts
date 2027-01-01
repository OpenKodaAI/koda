import { useTranslation } from 'react-i18next';
import type { StarterAgent } from '@/domain';

/** A starter teammate's name and role in the current language; the served text is the fallback. */
export function useStarterText() {
  const { t } = useTranslation('onboarding');
  return {
    name: (starter: Pick<StarterAgent, 'id' | 'name'>) =>
      t(`team.starters.${starter.id}.name`, { defaultValue: starter.name }),
    role: (starter: Pick<StarterAgent, 'id' | 'role'>) =>
      t(`team.starters.${starter.id}.role`, { defaultValue: starter.role }),
  };
}
