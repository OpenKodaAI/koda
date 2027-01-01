/** Items of the status bar other than the usage chips. */
export type StatusItemId =
  | 'agents'
  | 'needsYou'
  | 'today'
  | 'branch'
  | 'system'
  | 'killSwitch'
  | 'terminals'
  | 'ports'
  | 'memory'
  | 'hosts'
  | 'remote'
  | 'sync';

/** How much of each usage chip is drawn: everything, or the percentage only. */
export type UsageLevel = 'full' | 'no-bar';

export const usageLevels: UsageLevel[] = ['full', 'no-bar'];

export interface StatusMeasurements {
  /** Width of each provider chip at each level, keyed by provider id. */
  usage: Record<string, Record<UsageLevel, number>>;
  /** Width of the "+N" chip that collects collapsed providers. */
  overflow: number;
  /** Width of each item; missing or 0 means the item is not shown at all. */
  items: Partial<Record<StatusItemId, number>>;
  /** Gap between neighbouring items. */
  gap: number;
}

export interface StatusPlan {
  level: UsageLevel;
  /** Providers drawn as chips, most constrained first. */
  visibleProviders: string[];
  /** Providers folded into the "+N" chip. */
  collapsedProviders: string[];
  hidden: Set<StatusItemId>;
}

/** The navigation sits in the middle, so each side of it has the same room and gives way alone. */
const LEFT: readonly StatusItemId[] = ['agents', 'needsYou'];
const RIGHT: readonly StatusItemId[] = ['branch', 'today', 'system', 'killSwitch'];

type Step =
  | { kind: 'hide'; item: StatusItemId }
  | { kind: 'level'; level: UsageLevel }
  | { kind: 'collapse' }
  | { kind: 'collapse-all' };

/**
 * Order in which the left gives way as the window narrows: usage chips lose their bar, providers
 * fold into +N (the most constrained one last), then the count of running agents. "Needs you"
 * never hides.
 */
function leftSteps(providerCount: number): Step[] {
  return [
    { kind: 'level', level: 'no-bar' },
    ...Array.from({ length: Math.max(0, providerCount - 1) }, (): Step => ({ kind: 'collapse' })),
    { kind: 'hide', item: 'agents' },
    { kind: 'collapse-all' },
  ];
}

/** The right gives up the branch, then the day. The machine and the kill switch stay. */
const rightSteps: Step[] = [
  { kind: 'hide', item: 'branch' },
  { kind: 'hide', item: 'today' },
];

function total(widths: number[], gap: number): number {
  const shown = widths.filter((width) => width > 0);
  return shown.reduce((sum, width) => sum + width, 0) + Math.max(0, shown.length - 1) * gap;
}

const itemWidths = (ids: readonly StatusItemId[], plan: StatusPlan, m: StatusMeasurements) =>
  ids.map((id) => (plan.hidden.has(id) ? 0 : (m.items[id] ?? 0)));

/** The width that each side of a plan needs. */
export function planWidths(plan: StatusPlan, m: StatusMeasurements) {
  const usage = plan.visibleProviders.map((id) => m.usage[id]?.[plan.level] ?? 0);
  const folded = plan.collapsedProviders.length ? m.overflow : 0;
  return {
    left: total([...usage, folded, ...itemWidths(LEFT, plan, m)], m.gap),
    right: total(itemWidths(RIGHT, plan, m), m.gap),
  };
}

/**
 * Picks the richest layout that fits in `available` pixels on each side of the navigation.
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
  for (const step of leftSteps(providers.length)) {
    if (planWidths(plan, m).left <= available) break;
    plan = apply(plan, step);
  }
  for (const step of rightSteps) {
    if (planWidths(plan, m).right <= available) break;
    plan = apply(plan, step);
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
