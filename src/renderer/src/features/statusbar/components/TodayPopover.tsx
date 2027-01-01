import { ArrowRight } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { ModelIcon, modelFamily } from '@/design-system/brands';
import { AnimatedNumber, Button, InfoTip, PopoverClose } from '@/design-system/primitives';
import type { StatusSnapshotEntity } from '@/services';
import { formatCost, formatPercent, formatTokens } from '@/shared/lib/format';
import { useDates } from '@/shared/preferences';
import { todayMark } from '../lib/counts';
import { PopoverSection } from './PopoverSection';

export interface TodayPopoverProps {
  status: StatusSnapshotEntity;
  now: number;
}

/**
 * Tokens in / out / cached, money, top three models and a link to Reports, all from the snapshot
 * (L22 §9): billed money apart from the subscription work at API prices, "partial" while some
 * request has no price, and "—" for what is unknown.
 */
export function TodayPopover({ status, now }: TodayPopoverProps) {
  const { t, i18n } = useTranslation('statusbar');
  const dates = useDates();
  const navigate = useNavigate();
  const { today: data, todayCostUsd, todayEquivalentUsd, autonomousHosts } = status;
  const away = autonomousHosts.filter((host) => host.state !== 'linked');

  // What the numbers leave out or guess: behind the mark of the title.
  const notes = [
    data.unpricedRequests > 0 ? t('today.partial', { count: data.unpricedRequests }) : '',
    data.estimatedRequests > 0 ? t('today.estimated', { count: data.estimatedRequests }) : '',
    data.cliTurns > 0 ? t('today.cliTurns', { count: data.cliTurns }) : '',
    ...away.map((host) =>
      host.lastSyncAt
        ? t('today_excludes_host', {
            host: host.name,
            time: dates.relative(host.lastSyncAt, now),
          })
        : t('today.excludesHostNever', { host: host.name }),
    ),
  ].filter(Boolean);

  return (
    <PopoverSection
      title={
        <span className="flex items-center gap-1.5">
          {t('today.title')}
          {notes.length > 0 ? (
            <InfoTip>
              {notes.map((note) => (
                <span key={note} className="block">
                  {note}
                </span>
              ))}
            </InfoTip>
          ) : null}
        </span>
      }
      meta={
        <span className="text-lg font-semibold text-fg tabular">
          {todayCostUsd === null ? (
            '—'
          ) : (
            <AnimatedNumber
              value={todayCostUsd}
              format={(v) => `${todayMark(data)}${formatCost(v, i18n.language)}`}
            />
          )}
        </span>
      }
      className="flex flex-col gap-3"
      footer={
        <PopoverClose asChild>
          <Button
            size="sm"
            variant="ghost"
            iconRight={<ArrowRight strokeWidth={1.75} />}
            onClick={() => navigate('/reports')}
          >
            {t('today.reports')}
          </Button>
        </PopoverClose>
      }
    >
      <dl className="grid grid-cols-3 gap-2">
        {(
          [
            ['input', data.inputTokens],
            ['output', data.outputTokens],
            ['cached', data.cachedTokens],
          ] as const
        ).map(([kind, value]) => (
          <div key={kind} className="flex flex-col gap-0.5 rounded-md bg-inset px-2 py-1.5">
            <dt className="text-2xs text-fg-muted">{t(`today.${kind}`)}</dt>
            <dd className="text-sm font-medium text-fg tabular">
              <AnimatedNumber value={value} format={formatTokens} />
            </dd>
          </div>
        ))}
      </dl>
      {todayEquivalentUsd !== 0 ? (
        <p className="text-xs text-fg-muted tabular">
          {todayEquivalentUsd === null
            ? t('today.equivalentUnknown')
            : t('today.equivalent', { cost: formatCost(todayEquivalentUsd, i18n.language) })}
        </p>
      ) : null}
      <div className="flex flex-col gap-1.5">
        <h4 className="text-2xs font-medium text-fg-muted">{t('today.topModels')}</h4>
        {data.topModels.length === 0 ? (
          <p className="text-xs text-fg-muted">{t('today.noModels')}</p>
        ) : null}
        {data.topModels.map((model) => (
          <div key={model.modelId} className="flex items-center gap-2 text-xs">
            <ModelIcon
              model={modelFamily(model.modelId) ? model.modelId : model.label}
              size={14}
              label={null}
              color
              className="shrink-0"
            />
            <span className="min-w-0 flex-1 truncate text-fg-secondary">{model.label}</span>
            <span className="w-16 overflow-hidden rounded-full bg-active">
              <span
                className="block h-1 rounded-full bg-fg-muted"
                style={{ width: formatPercent(model.share) }}
              />
            </span>
            <span className="w-14 text-right text-fg-muted tabular">
              {formatTokens(model.tokens)}
            </span>
          </div>
        ))}
      </div>
    </PopoverSection>
  );
}
