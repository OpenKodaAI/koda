import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/design-system/primitives';
import { readQuery, useCommand, useQuery, type OutputOf } from '@/services';
import { QueryNotice } from '../components/QueryNotice';
import { SettingGroup } from '../components/SettingGroup';
import { SettingRow } from '../components/SettingRow';

type Entry = OutputOf<'settings.legacyReview'>[number];
function target({ key, value }: Entry) {
  if (typeof value !== 'string') return;
  if (key === 'permissionMode' && (value === 'auto-edit' || value === 'full-access'))
    return { row: 'permissionMode', value, permission: true };
  if (key === 'workspaceFolder' || key === 'git.worktreePath')
    return { row: key === 'workspaceFolder' ? key : 'worktreePath', value, permission: false };
}

function PreviousSetting({ entry, refresh }: { entry: Entry; refresh: () => Promise<void> }) {
  const { t } = useTranslation('settings');
  const property = target(entry);
  const label = property ? t(`rows.${property.row}.label`) : t('legacy.unknown');
  const apply = useCommand('settings.set');
  const dismiss = useCommand('settings.dismissLegacyReview');
  const [checking, setChecking] = useState(false);
  const [failed, setFailed] = useState(false);
  async function decide(write: boolean) {
    if (checking) return;
    setChecking(true);
    setFailed(false);
    try {
      await refresh();
      const pending = await readQuery('settings.legacyReview', {});
      if (!pending.some((item) => item.key === entry.key && item.value === entry.value)) return;
      if (write && property) await apply.run({ key: entry.key, value: property.value });
      else if (!write) await dismiss.run({ keys: [entry.key] });
      await refresh();
    } catch {
      setFailed(true);
    } finally {
      setChecking(false);
    }
  }
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 py-2">
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium text-fg">{label}</p>
        {property && (
          <bdi className="font-mono text-xs break-all whitespace-pre-wrap text-fg-secondary">
            {property.value}
          </bdi>
        )}
        {property?.permission && (
          <p className="text-xs text-fg-muted">{t(`options.permission.${property.value}`)}</p>
        )}
        {(failed || apply.state === 'error' || dismiss.state === 'error') && (
          <span role="alert" className="text-xs text-danger">
            {t('legacy.failed')}
          </span>
        )}
      </div>
      <Button
        variant="ghost"
        size="sm"
        disabled={checking}
        onClick={() => void decide(false)}
        aria-label={t('legacy.dismissKey', { label })}
      >
        {t('legacy.dismiss')}
      </Button>
      {property && (
        <Button
          variant="secondary"
          size="sm"
          disabled={checking}
          onClick={() => void decide(true)}
          aria-label={t('legacy.applyKey', { label })}
        >
          {t('legacy.apply')}
        </Button>
      )}
    </li>
  );
}

export function LegacyReview() {
  const review = useQuery('settings.legacyReview', {});
  if (review.status === 'ready' && review.data?.length === 0) return null;
  return (
    <SettingGroup id="earlier">
      <SettingRow
        id="previousSettings"
        below={
          review.status === 'ready' && review.data ? (
            <ul className="divide-y divide-line">
              {review.data.map((entry) => (
                <PreviousSetting key={entry.key} entry={entry} refresh={review.refetch} />
              ))}
            </ul>
          ) : (
            <QueryNotice query={review} />
          )
        }
      />
    </SettingGroup>
  );
}
