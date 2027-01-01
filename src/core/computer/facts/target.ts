import { originOf } from './domain';
import { escalationsIn } from './words';

/** What the Core read of the element that an action touches. The model names only the reference. */
export interface TargetFacts {
  role: string;
  /** What a person reads on it. Empty when the page gives nothing. */
  name: string;
  /** Every other label of it: a title, a hint, the text around it. Never what somebody typed. */
  texts: readonly string[];
  /** The `type` of the element, in lower case. */
  type: string;
  /** The form that the action sends, and the button that the browser presses for it. */
  form: { action: string; method: string; button: string } | null;
  /** The address of the frame that holds it. */
  frameUrl: string;
}

/** Whether the target is still the one that the person saw (R4449). */
export function sameTarget(before: TargetFacts, after: TargetFacts): boolean {
  return JSON.stringify(shown(before)) === JSON.stringify(shown(after));
}

function shown({ role, name, texts, type, form: sent, frameUrl }: TargetFacts) {
  // A form without an address goes to that of its document, which the page may write anew at each
  // letter. What the path says about the action still counts.
  const own = sent !== null && bare(sent.action) === bare(frameUrl);
  const form = own ? { ...sent, action: escalationsIn([pathOf(sent.action)]) } : sent;
  // A document without an origin of its own counts with its whole address.
  return [role, name, texts, type, form, originOf(frameUrl) ?? frameUrl];
}

const bare = (address: string) => address.replace(/[?#].*$/, '');

/** `/cart/placeOrder` without the host, whose name says nothing about the action. */
export function pathOf(action: string): string {
  try {
    return decodeURIComponent(new URL(action).pathname);
  } catch {
    return '';
  }
}
