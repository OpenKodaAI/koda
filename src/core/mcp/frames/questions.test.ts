import { expect, it } from 'vitest';
import { question } from './questions';

it('L15 AC 16: renders primitive, titled choice and multi-select fields with strict input bounds', () => {
  const result = question('eli_test', 600000, {
    mode: 'form',
    requestedSchema: {
      type: 'object',
      required: ['count'],
      properties: {
        note: { type: 'string', maxLength: 201 },
        day: { type: 'string', format: 'date' },
        count: { type: 'integer', minimum: 1, maximum: 4 },
        address: { type: 'string', oneOf: [{ const: 'a', title: 'Home' }] },
        enabled: { type: 'boolean' },
        long: { type: 'string', enum: ['a', 'b', 'c', 'd', 'e'] },
        multi: {
          type: 'array',
          items: { anyOf: [{ const: 'hello', title: 'Hello' }] },
          maxItems: 1,
        },
      },
    },
  });
  if (result.block.type !== 'form' || !result.validate) throw new Error('Expected form');
  expect(result.block.fields.map((field) => field.kind)).toEqual([
    'textarea',
    'date',
    'number',
    'radio',
    'toggle',
    'select',
    'checkbox',
  ]);
  expect(result.validate({ count: 1, address: 'a', multi: ['hello'] })).toEqual({
    count: 1,
    address: 'a',
    multi: ['hello'],
  });
  for (const values of [
    {},
    { count: 1.5 },
    { count: 0 },
    { count: 1, multi: ['bad'] },
    { count: 1, extra: 'unknown' },
    { count: 1, day: 'invalid' },
  ]) {
    expect(() => result.validate?.(values)).toThrow();
  }
});
it('L15 AC 16: rejects more than twenty fields or keys inherited from Object', () => {
  for (const properties of [
    Object.fromEntries(Array.from({ length: 21 }, (_, i) => [String(i), { type: 'string' }])),
    { constructor: { type: 'string' } },
  ]) {
    expect(() =>
      question('eli_test', 600000, { requestedSchema: { type: 'object', properties } }),
    ).toThrow();
  }
});

it('L15 AC 16: requires a timestamp for date-time fields and a day for dates', () => {
  const result = question('eli_test', 600000, {
    requestedSchema: {
      type: 'object',
      properties: {
        at: { type: 'string', format: 'date-time' },
        day: { type: 'string', format: 'date' },
      },
    },
  });
  expect(result.block).toMatchObject({
    fields: [{ kind: 'date', dateTime: true }, { kind: 'date' }],
  });
  expect(() => result.validate?.({ at: '2030-01-01' })).toThrow();
  const accepted = { at: '2030-01-01T14:00:00.000Z', day: '2030-01-01' };
  expect(result.validate?.(accepted)).toEqual(accepted);
});
