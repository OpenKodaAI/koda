import type { ReactNode } from 'react';
import { AnimatedNumber, Stat } from '@/design-system/primitives';
import { Sparkline, useElementSize } from '@/design-system/charts';

export interface StatCardProps {
  label: ReactNode;
  value: number;
  format: (value: number) => string;
  /** Null: nothing to compare with. */
  trend?: number | null;
  invertTrend?: boolean;
  hint?: ReactNode;
  spark: number[];
  sparkColor?: string;
  /** Changes when the data changes, to replay the sparkline. */
  animationKey: string;
}

/** One headline number of the stat row, with a tweening value and a sparkline under it. */
export function StatCard({
  label,
  value,
  format,
  trend,
  invertTrend,
  hint,
  spark,
  sparkColor,
  animationKey,
}: StatCardProps) {
  const [ref, { width }] = useElementSize<HTMLDivElement>();
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Stat
        label={label}
        value={<AnimatedNumber value={value} format={format} />}
        trend={trend ?? undefined}
        invertTrend={invertTrend}
        hint={hint}
      />
      <div ref={ref} className="h-8 w-full">
        {width > 0 ? (
          <Sparkline
            key={animationKey}
            values={spark}
            width={width}
            height={32}
            area
            color={sparkColor}
          />
        ) : null}
      </div>
    </div>
  );
}
