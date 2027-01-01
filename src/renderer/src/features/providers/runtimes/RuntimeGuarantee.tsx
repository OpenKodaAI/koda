import { ShieldCheck, ShieldAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button, Popover } from '@/design-system/primitives';
import type { Enforcement, RuntimePolicy } from './use-runtime-policy';

type Row = NonNullable<Enforcement['fullAccess']['uncovered']>[number];
export function GuaranteeRows({ rows }: { rows: readonly Row[] }) {
  const { t } = useTranslation('providers');
  return (
    <ul className="flex flex-col gap-2 text-sm">
      {rows.map((row) => (
        <li key={row.key} className="flex items-start gap-2">
          <span className="font-mono text-xs text-fg-muted">{row.letter}</span>
          {t('runtime.guarantee.' + row.key + '.' + row.letter, {
            defaultValue: t('runtime.guarantee.' + row.key + '.name'),
          })}
        </li>
      ))}
    </ul>
  );
}
export function RuntimeIdentity({ view }: { view: Pick<Enforcement, 'runtime' | 'target'> }) {
  const { t } = useTranslation('providers');
  return (
    <span className="font-medium break-words">
      {t('runtime.name.' + view.runtime, { defaultValue: view.runtime })} ·{' '}
      {view.target === 'local' ? t('runtime.local') : view.target}
    </span>
  );
}

export function RuntimeGuarantee({
  policy,
  compact = false,
}: {
  policy: RuntimePolicy;
  compact?: boolean;
}) {
  const { t } = useTranslation('providers');
  const { view, reason } = policy;
  if (!view)
    return (
      <Button
        size="sm"
        variant="ghost"
        disabled={policy.loading}
        onClick={() => void policy.refresh()}
        aria-label={reason}
        icon={<ShieldAlert />}
      >
        {compact ? null : reason}
      </Button>
    );
  const title = t('policy.guarantee.' + view.guarantee);
  const Icon = view.guarantee === 'full' ? ShieldCheck : ShieldAlert;
  return (
    <Popover
      align="end"
      trigger={
        <Button
          size="sm"
          variant="ghost"
          aria-label={title}
          className="shrink-0"
          icon={<Icon strokeWidth={1.75} />}
        >
          <span className={compact ? 'hidden @lg:inline' : undefined}>{title}</span>
        </Button>
      }
      className="w-88 max-w-full"
    >
      <div className="flex max-h-96 flex-col gap-3 overflow-y-auto text-sm">
        <RuntimeIdentity view={view} />
        {policy.caps && !reason && (
          <p className="text-xs text-fg-secondary">
            {[
              t(policy.caps.resume ? 'policy.resume' : 'policy.newSession'),
              t(policy.caps.steer === 'native' ? 'policy.steer' : 'policy.queue'),
              t(policy.caps.compact ? 'policy.compact' : 'policy.noCompact'),
            ].join(' ')}
          </p>
        )}
        <p className="text-xs text-fg-secondary">{t('policy.legend')}</p>
        <GuaranteeRows rows={view.rows.map((row) => ({ key: row.guardrail, letter: row.level }))} />
        {view.rows.some((row) => row.noteKey?.includes('own_config')) && (
          <p className="text-xs text-warning">{t('policy.ownConfig')}</p>
        )}
        {reason && (
          <Button
            size="sm"
            variant="ghost"
            disabled={policy.loading || policy.checking}
            onClick={() => void policy.refresh()}
          >
            {reason}
          </Button>
        )}
      </div>
    </Popover>
  );
}
