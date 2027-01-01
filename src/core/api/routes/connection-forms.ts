import type { McpServerDraft } from '@koda/contracts/entities/mcp';
import type { SecureFormTarget } from '@koda/contracts/entities/vault';
import { KodaError } from '../../kernel';
import type { FormAccess } from '../../secrets';

export function authorizeReference(
  forms: FormAccess | undefined,
  clientId: string,
  formId: string | undefined | null,
  target: SecureFormTarget,
) {
  if (!formId) return;
  if (!forms) throw new KodaError('secure_form.not_found');
  forms.authorizeForm(formId, clientId, target);
}
export function authorizeDraft(
  forms: FormAccess | undefined,
  clientId: string,
  draft: Pick<McpServerDraft, 'args' | 'env' | 'headers' | 'urlFormId'>,
  id?: string,
) {
  const target: SecureFormTarget = id ? { kind: 'mcp', id } : { kind: 'mcp' };
  const check = (formId?: string) => authorizeReference(forms, clientId, formId, target);
  check(draft.urlFormId);
  for (const field of [...(draft.env ?? []), ...(draft.headers ?? []), ...(draft.args ?? [])]) {
    if (typeof field !== 'string') check(field.secretFormId);
  }
}
