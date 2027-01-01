/** Items of the status bar other than the usage chips. */
export type StatusItemId =
  | 'agents'
  | 'needsYou'
  | 'today'
  | 'branch'
  | 'terminals'
  | 'ports'
  | 'memory'
  | 'hosts'
  | 'remote'
  | 'sync'
  | 'notifications'
  | 'killSwitch';

/** How much of each usage chip is drawn: everything, no mini bar, or percentages only. */
export type UsageLevel = 'full' | 'no-bar' | 'no-label';

export const usageLevels: UsageLevel[] = ['full', 'no-bar', 'no-label'];

export interface StatusMeasurements {
  /** Width of each provider chip at each level, keyed by provider id. */
  usage: Record<string, Record<UsageLevel, number>>;
  /** Width of the "+N" chip that collects collapsed providers. */
  overflow: number;
  /** Width of each item; missing or 0 means the item is not shown at all. */
  items: Partial<Record<StatusItemId, number>>;
  /** Gap between neighbouring items. */
  gap: number;
  /** Space kept free between the left and right groups. */
  spacer: number;
}

export interface StatusPlan {
  level: UsageLevel;
  /** Providers drawn as chips, most constrained first. */
  visibleProviders: string[];
  /** Providers folded into the "+N" chip. */
  collapsedProviders: string[];
  hidden: Set<StatusItemId>;
}

type Step =
  | { kind: 'hide'; item: StatusItemId }
  | { kind: 'level'; level: UsageLevel }
  | { kind: 'collapse' }
  | { kind: 'collapse-all' };

/**
 * Order in which things give way as the window narrows. Right-side items go first (right to left),
 * usage chips lose bars then labels, providers fold into +N (the most constrained one last), and
 * "Today", usage and "Needs you" hold out longest. "Needs you" never hides.
 */
function steps(providerCount: number): Step[] {
  return [
    { kind: 'hide', item: 'notifications' },
    { kind: 'hide', item: 'sync' },
    { kind: 'hide', item: 'hosts' },
    { kind: 'hide', item: 'remote' },
    { kind: 'hide', item: 'memory' },
    { kind: 'hide', item: 'ports' },
    { kind: 'hide', item: 'terminals' },
    { kind: 'level', level: 'no-bar' },
    { kind: 'hide', item: 'branch' },
    { kind: 'level', level: 'no-label' },
    { kind: 'hide', item: 'agents' },
    ...Array.from({ length: Math.max(0, providerCount - 1) }, (): Step => ({ kind: 'collapse' })),
    { kind: 'hide', item: 'today' },
    { kind: 'collapse-all' },
  ];
}

/** Total width a plan needs. */
export function planWidth(plan: StatusPlan, m: StatusMeasurements): number {
  const widths: number[] = [];
  for (const id of plan.visibleProviders) widths.push(m.usage[id]?.[plan.level] ?? 0);
  if (plan.collapsedProviders.length) widths.push(m.overflow);
  for (const [id, width] of Object.entries(m.items) as [StatusItemId, number][]) {
    if (width > 0 && !plan.hidden.has(id)) widths.push(width);
  }
  const shown = widths.filter((width) => width > 0);
  return (
    shown.reduce((sum, width) => sum + width, 0) + Math.max(0, shown.length - 1) * m.gap + m.spacer
  );
}

/**
 * Picks the richest layout that fits in `available` pixels.
 * `providers` must be ordered most constrained first.
 */
export function planStatusBar(
  available: number,
  providers: string[],
  m: StatusMeasurements,
): StatusPlan {
  let plan: StatusPlan = {
    level: 'full',
    visibleProviders: [...providers],
    collapsedProviders: [],
    hidden: new Set(),
  };
  if (planWidth(plan, m) <= available) return plan;

  for (const step of steps(providers.length)) {
    plan = apply(plan, step);
    if (planWidth(plan, m) <= available) return plan;
  }
  return plan;
}

function apply(plan: StatusPlan, step: Step): StatusPlan {
  switch (step.kind) {
    case 'hide':
      return { ...plan, hidden: new Set(plan.hidden).add(step.item) };
    case 'level':
      return { ...plan, level: step.level };
    case 'collapse': {
      if (plan.visibleProviders.length <= 1) return plan;
      const visible = plan.visibleProviders.slice(0, -1);
      const folded = plan.visibleProviders.at(-1)!;
      return {
        ...plan,
        visibleProviders: visible,
        collapsedProviders: [folded, ...plan.collapsedProviders],
      };
    }
    case 'collapse-all':
      return {
        ...plan,
        visibleProviders: [],
        collapsedProviders: [...plan.visibleProviders, ...plan.collapsedProviders],
      };
  }
}
