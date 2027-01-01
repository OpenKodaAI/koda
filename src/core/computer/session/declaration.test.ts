import { describe, expect, it } from 'vitest';
import { declareComputer } from './declaration';

describe('how a model gets the screen', () => {
  it('L23 AC 16: a native model gets the toolset of its vendor, every other one the tool of Koda', () => {
    expect(declareComputer({ computerUse: 'anthropic' })).toMatchObject({
      kind: 'native',
      driver: 'native:anthropic',
      tool: { type: 'computer_toolset_20260801' },
    });
    expect(declareComputer({ computerUse: 'openai' })).toMatchObject({
      kind: 'native',
      driver: 'native:openai',
      tool: { type: 'computer' },
    });
    for (const profile of [{ computerUse: null }, { computerUse: 'google' as const }, undefined])
      expect(declareComputer(profile)).toMatchObject({
        kind: 'generic',
        driver: 'generic',
        tool: { name: 'computer' },
      });
  });

  it('a version that Koda does not translate gets the tool of Koda', () => {
    expect(
      declareComputer({ computerUse: 'anthropic', computerUseTool: 'computer_20991231' } as never),
    ).toMatchObject({ kind: 'generic' });
  });

  it('keeps the picture inside the limits of the model', () => {
    const shot = { maxW: 1_024, maxH: 768, maxPixels: 700_000 };
    expect(declareComputer({ computerUse: null, computerUseScreenshot: shot }).limits).toEqual({
      maxWidth: 1_024,
      maxHeight: 768,
      maxPixels: 700_000,
    });
    expect(declareComputer(undefined).limits.maxWidth).toBe(1_568);
  });
});
