import { fadeUp, instant, slideIn, stagger } from './presets';

describe('motion presets', () => {
  it('slides from the requested side', () => {
    expect(slideIn('left').hidden).toMatchObject({ x: -16 });
    expect(slideIn('bottom', 8).hidden).toMatchObject({ y: 8 });
  });

  it('staggers children', () => {
    expect(stagger({ step: 0.03 }).visible).toMatchObject({
      transition: { staggerChildren: 0.03 },
    });
  });

  it('makes every transition instant', () => {
    const reduced = instant(fadeUp);
    expect(reduced.visible).toMatchObject({ opacity: 1, transition: { duration: 0 } });
    expect(reduced.exit).toMatchObject({ transition: { duration: 0 } });
  });
});
