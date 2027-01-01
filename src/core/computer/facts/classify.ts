import type { ToolClass } from '@koda/contracts/entities/tool';
import type { ComputerActionClass } from '@koda/contracts/views/computer';
import { pathOf, type TargetFacts } from './target';
import { ESCALATIONS, escalationsIn, type Escalation } from './words';

/** One row of the table of L23 §5.5. */
export interface ClassRule {
  risk: readonly ToolClass[];
  /** `always`: each call asks. `domain`: the first one of a site or a screen. */
  asks: 'never' | 'domain' | 'always' | 'network';
  /** "Allow for this session" is a possible answer. */
  grant: boolean;
}

export const CLASS_RULES: Readonly<Record<ComputerActionClass, ClassRule>> = {
  observe: { risk: ['read', 'network'], asks: 'never', grant: false },
  navigate: { risk: ['read', 'network'], asks: 'network', grant: true },
  pointer: { risk: ['computer'], asks: 'domain', grant: true },
  keyboard: { risk: ['computer'], asks: 'domain', grant: true },
  credential: { risk: ['computer', 'send'], asks: 'always', grant: false },
  upload: { risk: ['computer', 'send'], asks: 'always', grant: false },
  system: { risk: ['computer'], asks: 'always', grant: false },
  download: { risk: ['write'], asks: 'never', grant: false },
  takeover: { risk: [], asks: 'never', grant: false },
};

export interface Classified {
  escalation: Escalation[];
  /** No name: the person has to look each time. */
  unnamed: boolean;
}

/**
 * What the element says that it does (L23 §5.5). A form that is sent by POST gives data away, also
 * when no word says so. A form of a search uses GET.
 */
export function classifyTarget({ name, texts: labels, form }: TargetFacts): Classified {
  const texts = [name, ...labels];
  if (form) texts.push(form.button, pathOf(form.action));
  const found = new Set<Escalation>(escalationsIn(texts));
  if (form?.method === 'post') found.add('send');
  return {
    escalation: ESCALATIONS.filter((kind) => found.has(kind)),
    // A sign that nobody can see, or one of an icon font, is no name either.
    unnamed: !/[\p{L}\p{N}\p{P}\p{S}]/u.test(name),
  };
}

/** The classes that L09 decides for one call. */
export function riskOf(
  actionClass: ComputerActionClass,
  escalation: readonly Escalation[] = [],
): ToolClass[] {
  return [...new Set<ToolClass>([...CLASS_RULES[actionClass].risk, ...escalation])];
}
