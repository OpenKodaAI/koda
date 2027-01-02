import { useMemo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/shared/lib/cn';
import { useStatusModel } from '../hooks/use-status-model';
import { useStatusPlan } from '../hooks/use-status-plan';
import { usageLevels } from '../lib/overflow';
import { centerEntries, rightEntries } from './status-items';
import { UsageChip } from './UsageChip';
import { UsageOverflow } from './UsageOverflow';

export interface StatusBarProps {
  /** The navigation, between the two sides. */
  children?: ReactNode;
}

const side =
  'flex min-w-0 flex-1 basis-0 items-center gap-0.5 text-xs text-fg-muted transition-opacity duration-(--duration-fast)';

/**
 * The strip under the page: what the team does on the left, the navigation in the middle, the day
 * and the machine on the right. A hidden copy of every item is measured so each side can drop
 * detail and hide items (see `planStatusBar`) instead of wrapping or overlapping.
 */
export function StatusBar({ children }: StatusBarProps) {
  const { t } = useTranslation('statusbar');
  const model = useStatusModel();
  const { now } = model;
  const providerIds = useMemo(
    () => model.usage.map((chip) => chip.providerId as string),
    [model.usage],
  );
  const { plan, setSide, setMeasure } = useStatusPlan(providerIds);
  const left = centerEntries(model);
  const right = rightEntries(model);
  const byId = new Map(model.usage.map((chip) => [chip.providerId as string, chip]));
  const collapsed = plan.collapsedProviders.flatMap((id) => byId.get(id) ?? []);
  // The last values stay, dimmed, until a Core that started again sends its own (L22 §6).
  const dimmed = model.status && !model.live && 'opacity-60';

  return (
    <footer
      aria-label={t('title')}
      className="relative flex h-dock shrink-0 items-center gap-4 overflow-hidden px-3 on-frame"
    >
      <div ref={setSide} className={cn(side, dimmed)}>
        {left.map((entry) =>
          plan.hidden.has(entry.id) ? null : <span key={entry.id}>{entry.render()}</span>,
        )}
        {plan.visibleProviders.map((id) => {
          const limits = byId.get(id);
          return limits ? (
            <UsageChip key={id} limits={limits} now={now} level={plan.level} />
          ) : null;
        })}
        {collapsed.length ? <UsageOverflow usage={collapsed} now={now} /> : null}
      </div>
      {children}
      <div className={cn(side, 'justify-end', dimmed)}>
        {right.map((entry) =>
          plan.hidden.has(entry.id) ? null : <span key={entry.id}>{entry.render()}</span>,
        )}
      </div>

      <div
        ref={setMeasure}
        aria-hidden
        inert
        className="pointer-events-none invisible absolute top-0 left-0 flex w-max items-center"
      >
        {model.usage.flatMap((limits) =>
          usageLevels.map((level) => (
            <span
              key={`${limits.providerId}:${level}`}
              data-measure={`usage:${limits.providerId}:${level}`}
            >
              <UsageChip limits={limits} now={now} level={level} measure />
            </span>
          )),
        )}
        {model.usage.length > 1 ? (
          <span data-measure="overflow">
            <UsageOverflow usage={model.usage} now={now} measure />
          </span>
        ) : null}
        {[...left, ...right].map((entry) => (
          <span key={entry.id} data-measure={`item:${entry.id}`}>
            {entry.render(true)}
          </span>
        ))}
      </div>
    </footer>
  );
}
