import { useEffect, useMemo, useState } from 'react';
import {
  planStatusBar,
  type StatusItemId,
  type StatusMeasurements,
  type StatusPlan,
  type UsageLevel,
} from '../lib/overflow';

const GAP = 2;
// Minimum gap between the groups plus the separator after the usage chips.
const SPACER = 28;

/** Reads every `[data-measure]` child of the hidden measuring row. */
function readMeasurements(root: HTMLElement): StatusMeasurements {
  const m: StatusMeasurements = { usage: {}, overflow: 0, items: {}, gap: GAP, spacer: SPACER };
  for (const node of root.querySelectorAll<HTMLElement>('[data-measure]')) {
    const width = Math.ceil(node.getBoundingClientRect().width);
    const [kind, id, level] = (node.dataset.measure ?? '').split(':');
    if (kind === 'usage' && id && level) {
      m.usage[id] = { ...m.usage[id], [level as UsageLevel]: width } as Record<UsageLevel, number>;
    } else if (kind === 'overflow') {
      m.overflow = width;
    } else if (kind === 'item' && id) {
      m.items[id as StatusItemId] = width;
    }
  }
  return m;
}

/**
 * Measures the bar and a hidden copy of every item, then picks what fits (see `planStatusBar`).
 * Attach `setBar` to the visible bar and `setMeasure` to the hidden measuring row.
 */
export function useStatusPlan(providerIds: string[]) {
  const [bar, setBar] = useState<HTMLElement | null>(null);
  const [measure, setMeasure] = useState<HTMLElement | null>(null);
  const [available, setAvailable] = useState(Number.POSITIVE_INFINITY);
  const [measurements, setMeasurements] = useState<StatusMeasurements | null>(null);

  useEffect(() => {
    if (!bar) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setAvailable(Math.floor(entry.contentRect.width));
    });
    observer.observe(bar);
    return () => observer.disconnect();
  }, [bar]);

  useEffect(() => {
    if (!measure) return;
    let last = '';
    const update = () => {
      const next = readMeasurements(measure);
      const key = JSON.stringify(next);
      if (key === last) return;
      last = key;
      setMeasurements(next);
    };
    const observer = new ResizeObserver(update);
    observer.observe(measure);
    for (const child of measure.children) observer.observe(child);
    return () => observer.disconnect();
  }, [measure]);

  const plan = useMemo<StatusPlan>(
    () =>
      measurements
        ? planStatusBar(available, providerIds, measurements)
        : {
            level: 'full',
            visibleProviders: providerIds,
            collapsedProviders: [],
            hidden: new Set(),
          },
    [available, providerIds, measurements],
  );

  return { plan, setBar, setMeasure };
}
