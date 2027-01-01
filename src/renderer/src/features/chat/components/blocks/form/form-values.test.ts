import type { FormField } from '@/domain';
import { displayValue, initialValues, isEmpty, validateForm, withoutSecrets } from './form-values';

const fields: FormField[] = [
  { id: 'headline', kind: 'text', label: 'Headline', required: true },
  { id: 'notes', kind: 'textarea', label: 'Notes' },
  { id: 'seats', kind: 'number', label: 'Seats', required: true },
  {
    id: 'regions',
    kind: 'checkbox',
    label: 'Regions',
    required: true,
    options: [
      { value: 'eu', label: 'Europe' },
      { value: 'br', label: 'Brazil' },
    ],
  },
  { id: 'banner', kind: 'toggle', label: 'Banner', required: true },
  {
    id: 'billing',
    kind: 'select',
    label: 'Billing',
    defaultValue: 'annual',
    options: [{ value: 'annual', label: 'Annual' }],
  },
];

const labels = {
  yes: 'Yes',
  no: 'No',
  empty: '—',
  secret: 'Sent securely',
  formatDate: (iso: string) => `D:${iso}`,
};

describe('form values', () => {
  it('starts from defaults or empty values per kind', () => {
    expect(initialValues(fields)).toEqual({
      headline: '',
      notes: '',
      seats: undefined,
      regions: [],
      banner: false,
      billing: 'annual',
    });
  });

  it('flags every empty required field, never toggles', () => {
    expect(validateForm(fields, initialValues(fields))).toEqual({
      headline: 'required',
      seats: 'required',
      regions: 'required',
    });
  });

  it('passes once required fields are filled', () => {
    const values = { ...initialValues(fields), headline: 'Hi', seats: 5, regions: ['eu'] };
    expect(validateForm(fields, values)).toEqual({});
  });

  it('treats whitespace and NaN as empty', () => {
    expect(isEmpty('   ')).toBe(true);
    expect(isEmpty(Number.NaN)).toBe(true);
    expect(isEmpty(0)).toBe(false);
  });

  it('renders answers for the summary', () => {
    expect(displayValue(fields[3]!, ['eu', 'br'], labels)).toBe('Europe, Brazil');
    expect(displayValue(fields[4]!, true, labels)).toBe('Yes');
    expect(displayValue(fields[5]!, 'annual', labels)).toBe('Annual');
    expect(displayValue(fields[1]!, '', labels)).toBe('—');
  });

  it('never shows a secret again, only that one was sent', () => {
    const secret = { id: 'k', kind: 'secret', label: 'Key' } as const;
    expect(displayValue(secret, 'sk-live-123', labels)).toBe('Sent securely');
    expect(
      withoutSecrets([secret, fields[0]!], { k: 'sk-live-123', [fields[0]!.id]: 'x' }),
    ).toEqual({
      k: '',
      [fields[0]!.id]: 'x',
    });
  });
});
