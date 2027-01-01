import {
  BookOpen,
  CircleX,
  FilePen,
  FlaskConical,
  ListTree,
  MessageSquare,
  Wrench,
  type LucideIcon,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ChartLegend } from '@/design-system/charts';
import { chartSeries } from '@/design-system/tokens';
import type { SessionStep } from '@/services';
import { cn } from '@/shared/lib/cn';
import { formatDuration } from '@/shared/lib/format';
import { useFormatters } from '../lib/use-formatters';

export interface SessionStepListProps {
  steps: SessionStep[];
}

const ICONS: Record<SessionStep['kind'], LucideIcon> = {
  context: BookOpen,
  plan: ListTree,
  tool: Wrench,
  edit: FilePen,
  test: FlaskConical,
  reply: MessageSquare,
};

const COLORS = { input: chartSeries[0], cached: chartSeries[5], output: chartSeries[3] };

/** Steps of a session, each with a stacked bar of input / cached / output tokens. */
export function SessionStepList({ steps }: SessionStepListProps) {
  const { t } = useTranslation('reports');
  const f = useFormatters();
  const max = Math.max(1, ...steps.map((s) => s.tokens));

  return (
    <div className="flex flex-col gap-3">
      <ChartLegend
        items={[
          { name: t('usage.input'), color: COLORS.input },
          { name: t('usage.cached'), color: COLORS.cached },
          { name: t('usage.output'), color: COLORS.output },
        ]}
      />
      <ol className="flex flex-col">
        {steps.map((step, i) => {
          const Icon = step.failed ? CircleX : ICONS[step.kind];
          const parts = [
            { value: step.inputTokens, color: COLORS.input },
            { value: step.cachedTokens, color: COLORS.cached },
            { value: step.outputTokens, color: COLORS.output },
          ];
          return (
            <li key={step.id} className="flex gap-3 border-b border-line py-2.5 last:border-b-0">
              <span
                className={cn(
                  'mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-md bg-hover text-fg-secondary',
                  step.failed && 'bg-danger-soft text-danger',
                )}
              >
                <Icon strokeWidth={1.75} className="size-3.5" />
              </span>
              <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                <div className="flex items-baseline gap-2">
                  <span className="text-2xs text-fg-faint tabular">{i + 1}</span>
                  <span className="min-w-0 flex-1 truncate text-sm text-fg">
                    {t(`steps.${step.kind}`)}
                    {step.failed ? (
                      <span className="sr-only"> · {t('sessions.badge.failed')}</span>
                    ) : null}
                  </span>
                  <span className="font-mono text-xs text-fg-muted tabular">
                    {formatDuration(step.durationSeconds)}
                  </span>
                  <span className="min-w-14 text-right font-mono text-xs whitespace-nowrap text-fg tabular">
                    {f.usageCost(step)}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <div
                    className="flex h-1.5 flex-1 overflow-hidden rounded-full bg-active"
                    aria-hidden
                  >
                    <div
                      className="flex h-full gap-px"
                      style={{ width: `${(step.tokens / max) * 100}%` }}
                    >
                      {parts.map((part, k) => (
                        <span
                          key={k}
                          className="h-full first:rounded-l-full last:rounded-r-full"
                          style={{
                            width: `${(part.value / Math.max(1, step.tokens)) * 100}%`,
                            background: part.color,
                          }}
                        />
                      ))}
                    </div>
                  </div>
                  <span className="min-w-12 text-right font-mono text-xs text-fg-secondary tabular">
                    {f.tokens(step.tokens)}
                  </span>
                </div>
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
