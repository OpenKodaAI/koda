import { useTranslation } from 'react-i18next';
import { Button } from '@/design-system/primitives';
import { useCommand, useDataLayer, useQuery } from '@/services';
import { useReducedMotion } from '@/shared/preferences';

/** The system refused the last notification (R5664), and the way to let them through again. */
export function BlockedNotice() {
  const { t } = useTranslation('settings');
  const here = useDataLayer().target !== 'pwa';
  const list = useQuery('system.permissions.list', {}, { enabled: here });
  const request = useCommand('system.permissions.request');
  const still = useReducedMotion();
  const opens = list.data?.items.some(({ kind }) => kind === 'notifications') ?? false;
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-md bg-warning-soft px-3 py-2">
      <p role="status" className="min-w-0 flex-1 text-sm text-warning">
        {t('preview.blocked')}
      </p>
      {opens ? (
        <Button
          size="sm"
          loading={request.state === 'pending'}
          onClick={() => void request.run({ kind: 'notifications', still })}
        >
          {t('permissions.action.allow')}
        </Button>
      ) : null}
    </div>
  );
}
