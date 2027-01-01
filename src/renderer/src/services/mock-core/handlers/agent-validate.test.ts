import { describe, expect, it } from 'vitest';
import {
  TAKEN_NAME,
  validationCases,
} from '../../../../../../test/fixtures/agent-validation-table';
import { validateForm } from './agent-validate';

describe('mock agents.validate (L10 §5.1)', () => {
  it('L10 AC 2: returns the errors of the same literal 40-case table the Core test runs', () => {
    const cases = validationCases('prv_01JM0CK0000000000000000099');
    expect(cases).toHaveLength(40);
    for (const { step, form, errors } of cases) {
      const input = form as unknown as Record<string, unknown>;
      expect(validateForm(step, input, [TAKEN_NAME]), `${step} ${form.name}`).toEqual(errors);
    }
  });
});
