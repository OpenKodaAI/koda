import { useTranslation } from 'react-i18next';
import { Mascot } from '@/design-system/mascots';
import { EmptyState } from '@/design-system/primitives';

/** Centre of the Changes view when nothing is modified. */
export function CleanWorktree() {
  const { t } = useTranslation('code');
  return (
    <EmptyState
      className="h-full"
      icon={
        <Mascot
          spec={{ seed: 'clean-tree', shape: 'circle', hue: 'moss', accessory: 'none' }}
          mood="success"
          size="xl"
        />
      }
      title={t('changes.clean')}
      description={t('changes.cleanHint')}
    />
  );
}
