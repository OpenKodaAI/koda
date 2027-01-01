import { hueColor, hueSoft, mascotHueColor, mascotHues, mascotPalette } from './color';

const oklch = /^oklch\(\d(\.\d+)? \d(\.\d+)? \d+(\.\d+)?( \/ \d(\.\d+)?)?\)$/;

describe('mascotPalette', () => {
  it.each(mascotHues)('returns oklch colours for %s', (hue) => {
    for (const value of Object.values(mascotPalette(hue))) expect(value).toMatch(oklch);
  });

  it('has a closed palette of distinct furs', () => {
    expect(mascotHues.length).toBeGreaterThanOrEqual(10);
    const bases = new Set(mascotHues.map((hue) => mascotPalette(hue).base));
    expect(bases.size).toBe(mascotHues.length);
  });

  it('keeps neutral furs neutral as accents', () => {
    expect(mascotHueColor('fog')).toMatch(oklch);
    const chroma = (value: string) => Number(value.split(' ')[1]);
    expect(chroma(mascotHueColor('fog'))).toBeLessThan(chroma(mascotHueColor('sky')));
  });

  it('keeps degree hues in 0–360 and supports alpha', () => {
    expect(hueColor(400)).toContain(' 40)');
    expect(hueColor(-20)).toContain(' 340)');
    expect(hueSoft(155)).toMatch(/\/ 0\.16\)$/);
  });
});
