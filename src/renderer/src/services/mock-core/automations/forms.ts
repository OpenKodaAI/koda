import { fail } from '../kernel';
import type { MockContext } from '../handlers/types';

/** Claims a submitted Secure Form of an automation (L03 §5.4). The mock keeps no typed value. */
export function claimAutomationForm(ctx: MockContext, formId: unknown): void {
  const form = typeof formId === 'string' ? ctx.state.providers.forms.get(formId) : undefined;
  if (!form || form.clientId !== ctx.clientId || form.state === 'pending')
    fail('secure_form.not_found', String(formId));
  if (form.state !== 'submitted' || form.claimed) fail('secure_form.answered');
  form.claimed = true;
}
