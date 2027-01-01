import { useTranslation } from 'react-i18next';
import { Mascot } from '@/design-system/mascots';
import { Button, EmptyState } from '@/design-system/primitives';
import type { MascotSpec } from '@/domain';

export interface CaughtUpProps {
  spec?: MascotSpec;
  /** Read items are folded away. */
  readHidden: boolean;
  onShowRead: () => void;
}

const fallback: MascotSpec = { seed: 'inbox', shape: 'circle', hue: 'moss', accessory: 'none' };

/** Nothing unread: a happy mascot, and a way back to earlier items. */
export function CaughtUp({ spec, readHidden, onShowRead }: CaughtUpProps) {
  const { t } = useTranslation('inbox');
  return (
    <EmptyState
      className="flex-1"
      icon={<Mascot spec={spec ?? fallback} mood="success" size="2xl" />}
      title={t('empty.title')}
      description={t('empty.description')}
      action={
        readHidden ? (
          <Button variant="ghost" size="sm" onClick={onShowRead}>
            {t('empty.showRead')}
          </Button>
        ) : undefined
      }
    />
  );
}
