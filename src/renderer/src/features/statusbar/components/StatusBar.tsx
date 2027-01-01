import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/shared/lib/cn';
import { useStatusModel } from '../hooks/use-status-model';
import { useStatusPlan } from '../hooks/use-status-plan';
import { usageLevels } from '../lib/overflow';
import { centerEntries, rightEntries } from './status-items';
import { UsageChip } from './UsageChip';
import { UsageOverflow } from './UsageOverflow';

/**
 * The 28px strip at the bottom of the window. A hidden copy of every item is measured so the bar
 * can drop detail and hide items (see `planStatusBar`) instead of wrapping or overlapping.
 */
export function StatusBar() {
  const { t } = useTranslation('statusbar');
  const model = useStatusModel();
  const { now } = model;
  const providerIds = useMemo(
    () => model.usage.map((chip) => chip.providerId as string),
    [model.usage],
  );
  const { plan, setBar, setMeasure } = useStatusPlan(providerIds);
  const center = centerEntries(model);
  const right = rightEntries(model);
  const byId = new Map(model.usage.map((chip) => [chip.providerId as string, chip]));
  const collapsed = plan.collapsedProviders.flatMap((id) => byId.get(id) ?? []);

  return (
    <footer
      ref={setBar}
      aria-label={t('title')}
      // The last values stay, dimmed, until a Core that started again sends its own (L22 §6).
      className={cn(
        'relative flex h-statusbar shrink-0 items-center gap-0.5 overflow-hidden px-1.5 text-xs text-fg-muted transition-opacity duration-(--duration-fast)',
        model.status && !model.live && 'opacity-60',
      )}
    >
      {plan.visibleProviders.map((id) => {
        const limits = byId.get(id);
        return limits ? <UsageChip key={id} limits={limits} now={now} level={plan.level} /> : null;
      })}
      {collapsed.length ? <UsageOverflow usage={collapsed} now={now} /> : null}
      {model.usage.length ? <span aria-hidden className="mx-1 h-3.5 w-px bg-line" /> : null}
      {center.map((entry) =>
        plan.hidden.has(entry.id) ? null : <span key={entry.id}>{entry.render()}</span>,
      )}
      <span className="min-w-4 flex-1" />
      {right.map((entry) =>
        plan.hidden.has(entry.id) ? null : <span key={entry.id}>{entry.render()}</span>,
      )}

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
        {[...center, ...right].map((entry) => (
          <span key={entry.id} data-measure={`item:${entry.id}`}>
            {entry.render(true)}
          </span>
        ))}
      </div>
    </footer>
  );
}
