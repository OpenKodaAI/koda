import { expect, it } from 'vitest';
import { createCatalog, eventNames } from './catalog';
import { fakeVendor, sourceOf } from './testing';

const accounts = { get: () => undefined, list: () => [], actorOf: () => null };

it('L18 AC 64: the catalogue marks a source whose changes are told from the second look on', () => {
  const sources = [
    sourceOf('sentry', fakeVendor(), { changesFromSecondObservation: true }),
    sourceOf('linear', fakeVendor()),
  ];
  const listed = createCatalog({ sources, accounts })();
  expect(listed.map((row) => [row.source, row.changesFromSecondObservation])).toEqual([
    ['koda', undefined],
    ['sentry', true],
    ['linear', undefined],
  ]);
});

it('L18 AC 48: a trigger may use exactly the names and fields that the catalogue lists', () => {
  const sources = [sourceOf('linear', fakeVendor())];
  const names = eventNames(sources);
  for (const { source, events } of createCatalog({ sources, accounts })())
    for (const { name, fields } of events) {
      expect(names.knows(source, name)).toBe(true);
      expect(names.fields?.(source, name)).toEqual(fields);
    }
  expect(names.knows('linear', 'issue.removed')).toBe(false);
});
