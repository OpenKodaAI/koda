import type { SecureFormTarget } from '@koda/contracts/entities/vault';
import { KodaError } from '../kernel';
import type { FormRow } from './form-rows';
import type { FormAccess } from './ports';

function mismatch(): never {
  throw new KodaError('secure_form.not_found');
}

export function checkFormClient(form: FormRow, clientId: string) {
  if (form.origin === 'ui' && (!form.ui_target_kind || form.ui_client_id !== clientId)) mismatch();
}

export function formAccess(get: (id: string) => FormRow | undefined): FormAccess['authorizeForm'] {
  return (formId, clientId, target) => {
    const form = get(formId);
    if (!form || form.origin !== 'ui' || form.ui_target_kind !== target.kind) mismatch();
    checkFormClient(form, clientId);
    if (form.ui_target_id && !matches(form.ui_target_id, target)) mismatch();
    return form.ui_target_id ?? undefined;
  };
}

function matches(id: string, target: SecureFormTarget & { probe?: boolean }) {
  if (target.probe && target.kind === 'provider-credential') return true;
  return id === target.id;
}
