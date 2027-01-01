import { expect, it } from 'vitest';
import { IMPORT_RULES } from '../../src/core/settings/import-sanitizer';
import {
  pageOfSetting,
  SETTING_ROWS,
} from '../../src/renderer/src/features/settings/import-report/setting-rows';

it('L02 §5.10: the report of an import has a name and a page for each setting it did not take', () => {
  const told = Object.entries(IMPORT_RULES).flatMap(([key, rule]) =>
    rule === 'keep' || rule === 'covered' ? [] : [key],
  );
  expect(Object.keys(SETTING_ROWS).sort()).toEqual(told.sort());
  for (const key of told) expect(pageOfSetting(key), key).toMatch(/^\/settings\/[a-z]+$/);
});
