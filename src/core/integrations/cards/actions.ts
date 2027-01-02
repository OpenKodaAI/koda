import type { ServiceAction } from '@koda/contracts/service-cards';
import { SERVICE_TEXT_ACTIONS } from '@koda/contracts/service-cards';
import type { ActionItem, ActionRule, Item } from './ports';
import { serviceCards } from './services';

/** What a click does: one tool of the integration, with arguments that Koda writes itself. */
export interface PlannedAction {
  tool: string;
  args: Record<string, unknown>;
  after(answer: unknown): Partial<Pick<Item, 'url' | 'state'>>;
}

/** A tool may run with these arguments: it exists, its permission is on and its schema agrees. */
export type Runnable = (tool: string, args: Record<string, unknown>) => boolean;

/** Any words pass the schema as well as these do. */
const SAMPLE_TEXT = 'text';

function rulesOf(integrationId: string, item: Item): readonly ActionRule[] {
  return serviceCards(integrationId)?.actions?.[item.kind] ?? [];
}

function target(item: Item): ActionItem | null {
  return item.ref === undefined ? null : { ...item, ref: item.ref, data: item.data ?? {} };
}

function plan(
  integrationId: string,
  item: Item,
  action: ServiceAction,
  text: string,
  runnable: Runnable,
): PlannedAction | null {
  const subject = target(item);
  if (!subject) return null;
  for (const rule of rulesOf(integrationId, item)) {
    if (rule.action !== action) continue;
    const args = rule.args(subject, text);
    if (args && runnable(rule.tool, args))
      return { tool: rule.tool, args, after: (answer) => rule.after?.(answer) ?? {} };
  }
  return null;
}

/** The actions that the person can take on an item now. */
export function actionsFor(integrationId: string, item: Item, runnable: Runnable): ServiceAction[] {
  const offered = new Set(rulesOf(integrationId, item).map((rule) => rule.action));
  return [...offered].filter(
    (action) => plan(integrationId, item, action, SAMPLE_TEXT, runnable) !== null,
  );
}

export function planAction(
  integrationId: string,
  item: Item,
  action: ServiceAction,
  text: string | undefined,
  runnable: Runnable,
): PlannedAction | null {
  if (SERVICE_TEXT_ACTIONS.includes(action) && !text) return null;
  return plan(integrationId, item, action, text ?? '', runnable);
}
