import { expect, it } from 'vitest';
import { connectedInput, connectedOutput } from './connected-schema';
import { createRedactor } from '../../secrets';

const query = { type: 'string', maxLength: 60, description: 'private helper text' };
const schema = { type: 'object', required: ['query'], properties: { query } };
it.each([
  null,
  {},
  { ...schema, required: ['query', 'document'] },
  { ...schema, properties: { query: { type: 'array' } } },
  { ...schema, properties: { query, site: { type: 'integer' } } },
  { ...schema, properties: { query: { type: 'string', pattern: '^.*' } } },
  { ...schema, anyOf: [] },
])('L08 AC 2: reject incompatible search schema %j', (raw) => {
  expect(connectedInput(raw)).toBeUndefined();
});
it('L08 AC 2: expose only compatible filters and enforce both sets of bounds', () => {
  const parsed = connectedInput({
    ...schema,
    properties: {
      query,
      max_results: { type: 'integer', maximum: 10, default: 4 },
      site: { type: 'string' },
    },
  })!;
  expect(JSON.stringify(parsed.schema)).not.toContain('private helper');
  expect(parsed.args({ query: 'ok' })).toEqual({ query: 'ok', max_results: 8 });
  expect(parsed.args({ query: 'ok', site: 'site.example', max_results: 1 })).toEqual({
    query: 'ok',
    site: 'site.example',
    max_results: 1,
  });
  for (const queryInput of [
    { query: '   ' },
    { query: 'a'.repeat(61) },
    { query: 'ok', max_results: 11 },
    { query: 'ok', recency_days: 2 },
    { query: 'ok', koda_account: 'x' },
  ])
    expect(parsed.args(queryInput)).toBeUndefined();
  const only = connectedInput(schema)!;
  expect(only.args({ query: 'ok' })).toEqual({ query: 'ok' });
  expect(only.args({ query: 'ok', site: 'hidden' })).toBeUndefined();
});

it.each([
  'javascript:alert(1)',
  'http://127.0.0.1/',
  'https://localhost./',
  'https://a:b@site.example/',
  'https://metadata.google.internal/',
  'https://[::1]/',
])('L09 AC 22: unsafe address %s cannot grant fetch provenance', (url) => {
  expect(() => connectedOutput({ results: [{ url }] }, 8, createRedactor())).toThrow();
});
it('L09 AC 22: normalize and bound exactly the returned citations', () => {
  const data = {
    results: [
      {
        url: 'https://EXAMPLE.org:443/a#anchor',
        site: 'lie',
        title: 'a'.repeat(600),
        snippet: 's'.repeat(501),
      },
      { url: 'https://example.org/b' },
    ],
  };
  expect(connectedOutput(data, 1, createRedactor())).toEqual([
    {
      url: 'https://example.org/a',
      site: 'example.org',
      title: 'a'.repeat(500),
      snippet: 's'.repeat(500),
    },
  ]);
  for (const invalid of [
    'text',
    { results: [{}] },
    { results: [{ url: 'https://example.org/', private: 'internal' }] },
    { results: [], isError: true },
  ])
    expect(() => connectedOutput(invalid, 8, createRedactor())).toThrow();
});
