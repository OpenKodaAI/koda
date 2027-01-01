import { Eye } from 'lucide-react';
import { useTranslation } from 'react-i18next';

/** In the place of the composer on a phone that may not write (L24 §5.4), before anybody types. */
export function ReadOnlyNote() {
  const { t } = useTranslation('chat');
  return (
    <p
      role="note"
      className="flex items-start gap-2 rounded-2xl border border-line bg-surface px-3.5 py-3 text-sm text-fg-secondary"
    >
      <Eye aria-hidden strokeWidth={1.75} className="mt-0.5 size-4 shrink-0" />
      {t('composer.readOnlyPhone')}
    </p>
  );
}
