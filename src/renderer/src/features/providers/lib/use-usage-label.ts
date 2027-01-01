import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import type { UsageWindow } from '@/domain';

/** Name of a usage window ("Weekly", "Opus weekly"…) in the current language. */
export function useUsageLabel(): (window: Pick<UsageWindow, 'id' | 'label'>) => string {
  const { t } = useTranslation('providers');
  return useCallback(
    (window) =>
      t(`usageWindow.${window.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`, { defaultValue: window.label }),
    [t],
  );
}
