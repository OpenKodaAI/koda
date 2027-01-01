import { describe, expect, it } from 'vitest';
import { FIXTURE_TOOLS } from '../../../../test/fixtures/tools';
import { FIXTURE_TOOL_DATA } from './fixture-tools';

describe('fixture tools registered by test builds (M3 breakdown §2.6)', () => {
  it('are exactly `test/fixtures/tools`', () => {
    expect(FIXTURE_TOOL_DATA).toEqual(FIXTURE_TOOLS);
  });
});
