import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useDataLayer } from '@/services';

/**
 * An action that the Core takes from its own computer only. A paired device reads where to do it,
 * in the place of a button that would be refused (L24 §5.6, L26 §5.6).
 */
export function OnComputer({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  if (useDataLayer().target !== 'pwa') return children;
  return <span className="text-xs text-fg-muted">{t('local_only')}</span>;
}
