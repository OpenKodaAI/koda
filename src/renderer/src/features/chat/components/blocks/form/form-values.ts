import type { FormField } from '@/domain';

export type FieldValue = string | number | boolean | string[] | undefined;
export type FormValues = Record<string, FieldValue>;
export type FormErrors = Record<string, 'required'>;

function emptyValue(field: FormField): FieldValue {
  switch (field.kind) {
    case 'checkbox':
      return [];
    case 'toggle':
      return false;
    case 'number':
      return undefined;
    default:
      return '';
  }
}

/** Starting values: each field's default, or the empty value for its kind. */
export function initialValues(fields: FormField[]): FormValues {
  return Object.fromEntries(
    fields.map((field) => [field.id, field.defaultValue ?? emptyValue(field)]),
  );
}

/** The values with every secret field emptied (they are write-only, L03 §5.4). */
export function withoutSecrets(fields: FormField[], values: FormValues): FormValues {
  const next = { ...values };
  for (const field of fields) if (field.kind === 'secret') next[field.id] = '';
  return next;
}

export function isEmpty(value: FieldValue): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value === 'string') return value.trim() === '';
  if (typeof value === 'number') return Number.isNaN(value);
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

/** Required fields that are still empty. A toggle is always answered. */
export function validateForm(fields: FormField[], values: FormValues): FormErrors {
  const errors: FormErrors = {};
  for (const field of fields) {
    if (field.required && field.kind !== 'toggle' && isEmpty(values[field.id])) {
      errors[field.id] = 'required';
    }
  }
  return errors;
}

export interface DisplayLabels {
  yes: string;
  no: string;
  empty: string;
  /** What a secret field reads as once sent. */
  secret: string;
  formatDate: (iso: string) => string;
}

/** How an answer reads in the submitted summary. */
export function displayValue(field: FormField, value: FieldValue, labels: DisplayLabels): string {
  // A secret is never shown again, not even as dots: only that one was sent.
  if (field.kind === 'secret') return labels.secret;
  if (field.kind === 'toggle') return value ? labels.yes : labels.no;
  if (isEmpty(value)) return labels.empty;
  const optionLabel = (v: string) =>
    field.options?.find((option) => option.value === v)?.label ?? v;
  if (Array.isArray(value)) return value.map(optionLabel).join(', ');
  if (field.kind === 'select' || field.kind === 'radio') return optionLabel(String(value));
  if (field.kind === 'date') return labels.formatDate(String(value));
  return String(value);
}
