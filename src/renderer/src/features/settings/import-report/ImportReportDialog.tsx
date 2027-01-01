import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Link as RouterLink } from 'react-router';
import { Dialog, Link } from '@/design-system/primitives';
import { useHosts } from '@/features/hosts';
import { usePagedQuery, useQuery } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';
import { useDates } from '@/shared/preferences';
import { groupsOf, type ImportReport, type ReportGroup } from './groups';
import { SETTING_ROWS } from './setting-rows';

/** More names than this are a count: the page of the group lists them all. */
const NAMED = 5;

/** The names of what was turned off, where a person knows it by one. An id is never shown. */
function useNames() {
  const { t } = useTranslation('settings');
  const automations = usePagedQuery('automations.list', {}).items;
  const { all: hosts } = useHosts();
  return ({ items }: ReportGroup): string[] =>
    items.flatMap(({ kind, id }) => {
      if (kind === 'trusted_folder' || kind === 'media_host' || kind === 'workspace_file')
        return [id];
      if (kind === 'settings' && SETTING_ROWS[id]) return [t(`rows.${SETTING_ROWS[id]}.label`)];
      const row =
        kind === 'automations'
          ? automations.find((automation) => automation.id === id)
          : kind === 'hosts'
            ? hosts?.find((host) => host.id === id)
            : undefined;
      return row ? [row.name] : [];
    });
}

/** What an import or a restore turned off, with the way to each of it (L02 §5.10, §9). */
export function ImportReportDialog({
  report,
  onClose,
}: {
  report: ImportReport;
  onClose: () => void;
}) {
  const { t } = useTranslation('settings');
  const dates = useDates();
  const names = useNames();
  const groups = useMemo(() => groupsOf(report), [report]);
  const providers = useQuery('providers.list', {});
  const connection = (id: string) => providers.data?.find((row) => row.id === id)?.name;
  const go = (to: string) => (
    <Link asChild>
      <RouterLink to={to} onClick={onClose}>
        {t('importReport.open')}
      </RouterLink>
    </Link>
  );
  return (
    <Dialog
      open
      onOpenChange={(open) => (open ? undefined : onClose())}
      title={t(`importReport.title.${report.source}`)}
      description={t(`importReport.about.${report.source}`, {
        date: dates.dateTime(report.importedAt),
      })}
      closeLabel={t('common:actions.close')}
    >
      <ul className="flex flex-col divide-y divide-line text-sm text-fg">
        {groups.map((group) => {
          const named = names(group);
          // The CLIs share one row in Settings.
          const known = [...new Set(named)];
          const unnamed = group.items.length - named.length;
          const rest = unnamed + known.length - Math.min(known.length, NAMED);
          return (
            <li key={`${group.labelKey}:${group.table ?? ''}:${group.to ?? ''}`} className="py-2.5">
              <p>
                {group.table ? (
                  <>
                    {t(`safety.integrity.tables.${group.table}`, {
                      defaultValue: t('safety.integrity.tables.other'),
                    })}
                    {': '}
                  </>
                ) : null}
                {translateMessage({ key: group.labelKey })}
              </p>
              <p className="flex flex-wrap items-baseline gap-x-2 text-xs wrap-anywhere text-fg-muted">
                {known.slice(0, NAMED).map((name) => (
                  <bdi key={name}>{name}</bdi>
                ))}
                {rest > 0 ? (
                  <span>
                    {t(known.length > 0 ? 'importReport.more' : 'importReport.items', {
                      count: rest,
                    })}
                  </span>
                ) : null}
                {group.to ? go(group.to) : null}
              </p>
            </li>
          );
        })}
        {report.endpoints.length > 0 ? (
          <li className="py-2.5">
            <p>{t('importReport.endpoints')}</p>
            <ul className="flex flex-col text-xs text-fg-muted">
              {report.endpoints.map(({ connectionId, baseUrl }) => (
                <li key={connectionId} className="wrap-anywhere">
                  {connection(connectionId)} <span className="font-mono">{baseUrl}</span>
                </li>
              ))}
            </ul>
            <p className="text-xs">{go('/settings/providers')}</p>
          </li>
        ) : null}
        {report.devicesRevoked > 0 ? (
          <li className="py-2.5">
            <p>{t('importReport.devices', { count: report.devicesRevoked })}</p>
            <p className="text-xs">{go('/settings/remote')}</p>
          </li>
        ) : null}
        {groups.length === 0 && report.endpoints.length === 0 && report.devicesRevoked === 0 ? (
          <li className="py-2.5 text-fg-muted">{t('importReport.nothing')}</li>
        ) : null}
      </ul>
    </Dialog>
  );
}
