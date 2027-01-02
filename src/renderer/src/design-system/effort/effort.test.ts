import { chipMarks } from './cells';
import { effortLights } from './draw';
import { effortEffect, ultraEffect } from './effect';
import { light, type Point } from './field';
import { play } from './play';

/** One of each name in the catalogue of Nocthly. */
const geminis = [
  'gemini-4-carbon',
  'gemini-4-neon',
  'gemini-helium',
  'gemini-4-hydrogen',
  'gemini-3.8-flash',
  'gemini-3.5-flash-lite',
  'gemini-3.1-pro-preview',
];
const band = { width: 292, height: 42 };
const chip = { width: 170, height: 28 };
const of = (provider: string, slug: string) => effortEffect({ provider, slug });
/** What is drawn with particles: by the name of the model, and at the level above `max`. */
const particles = [
  ...geminis.map((slug) => [slug, of('google', slug)] as const),
  ...['gpt-6.2-sol', 'gpt-6.3-astra', 'claude-opus-5-6'].map(
    (slug) => [`${slug} at ultra`, ultraEffect(of('', slug))] as const,
  ),
];

describe('the drawing of the last level', () => {
  it('every line of models has its own', () => {
    const all = [
      ...['claude-fable-5-2', 'claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5'].map(
        (slug) => of('anthropic', slug),
      ),
      ...['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6-luna'].map((slug) =>
        of('openai', slug),
      ),
      ...geminis.map((slug) => of('google', slug)),
    ];
    expect(new Set(all.map((effect) => JSON.stringify(effect))).size).toBe(all.length);
    expect(new Set(all.map(({ pattern }) => pattern)).size).toBe(12);
  });

  it('follows the name before who serves it, and has one for a maker that nobody knows', () => {
    expect(of('openrouter', 'anthropic/claude-sonnet-5-6').pattern).toBe('mosaic');
    expect(of('claude-code', 'something-new').pattern).toBe('mosaic');
    expect(of('google', 'gemini-5-xenon').pattern).toBe('aurora');
    expect(of('google', '').pattern).toBe('aurora');
    expect(of('codex', 'gpt-6.2-sol')).toEqual(of('openai', 'gpt-6.2-sol'));
    expect(effortEffect().pattern).toBe('ripple');
  });

  it('ultra is drawn in the colours of the model', () => {
    const sol = of('codex', 'gpt-6.2-sol');
    expect(ultraEffect(sol)).toEqual({ ...sol, pattern: 'swarm' });
  });

  it('the dots stay within their range and move', () => {
    const points: [number, Point][] = [];
    for (let column = 0; column < 60; column++)
      for (let row = -4; row <= 4; row++)
        points.push([column / 60, { x: column * 5 - 255, y: row * 5 }]);
    for (const pattern of ['ripple', 'rays', 'hills', 'moon'] as const) {
      const at = (time: number) => points.map(([x, point]) => light(pattern, x, point, time));
      expect(at(1).every((value) => value >= 0 && value <= 1)).toBe(true);
      expect(at(1)).not.toEqual(at(2.3));
    }
  });

  it.each(['claude-opus-5-6', 'gpt-6-luna', 'gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6.3-astra'])(
    'the small one of %s moves and stays quiet',
    (slug) => {
      const effect = of('openai', slug);
      const moments = [4, 4.0625, 5, 60].map((time) => chipMarks(effect, chip, time));
      expect(moments[0]).not.toEqual(moments[1]);
      for (const marks of moments) {
        expect(marks.length).toBeGreaterThan(0);
        expect(marks.length).toBeLessThan(350);
        expect(marks.every(({ color }) => color.opacity <= 0.45)).toBe(true);
      }
      expect(effortLights(effect, chip, 4)).toEqual([]);
    },
  );

  it.each(particles)('the particles of %s are a function of the time', (_, effect) => {
    for (const [size, isSmall] of [
      [band, false],
      [chip, true],
    ] as const) {
      const at = (time: number) => effortLights(effect, size, time, isSmall);
      expect(at(4)).toEqual(at(4));
      expect(at(4)).not.toEqual(at(4.0625));
      for (const time of [0, 0.35, 1, 4, 61.7, 86_400]) {
        const lights = at(time);
        expect(lights.length).toBeGreaterThan(0);
        expect(lights.length).toBeLessThan(700);
        for (const { color, radius, place } of lights) {
          expect(color.opacity >= 0 && color.opacity <= 1 && radius >= 0).toBe(true);
          expect(Number.isFinite(place.x) && Number.isFinite(place.y)).toBe(true);
        }
      }
    }
    expect(effortLights(effect, { width: 0, height: 0 }, 4)).toEqual([]);
  });

  it.each(particles)('nothing bright is where %s says the level', (_, effect) => {
    const edge = band.width * 0.3;
    for (let time = 0; time < 12; time += 0.7) {
      const left = effortLights(effect, band, time).filter(({ shape, place, radius }) => {
        if (shape.kind === 'curve') return false;
        return shape.kind === 'tail' ? shape.to.x < edge : place.x + radius < edge;
      });
      expect(left.every(({ color }) => color.opacity < 0.1)).toBe(true);
    }
  });
});

describe('when it is drawn', () => {
  const frames: FrameRequestCallback[] = [];
  let onSight: (entries: { isIntersecting: boolean }[]) => void;
  let hidden = false;
  let stop = () => {};

  beforeEach(() => {
    frames.length = 0;
    hidden = false;
    vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => frames.push(run));
    vi.stubGlobal('cancelAnimationFrame', () => frames.splice(0));
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(run: typeof onSight) {
          onSight = run;
        }
        observe() {}
        disconnect() {}
      },
    );
    vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
  });
  afterEach(() => {
    stop();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function started(isStill = false) {
    const canvas = document.createElement('canvas');
    const pen = { setTransform: vi.fn() } as unknown as CanvasRenderingContext2D;
    vi.spyOn(canvas, 'getContext').mockReturnValue(pen as never);
    vi.spyOn(canvas, 'offsetWidth', 'get').mockReturnValue(292);
    vi.spyOn(canvas, 'offsetHeight', 'get').mockReturnValue(42);
    const times: number[] = [];
    stop = play(canvas, {
      ...{ interval: 1 / 30, start: isStill ? 4 : 0, isStill },
      draw: (_, __, time) => times.push(time),
    });
    const tick = (now: number) => frames.splice(0).forEach((run) => run(now));
    return { times, tick };
  }

  it('at most 30 times a second', () => {
    const { times, tick } = started();
    for (let frame = 0; frame <= 60; frame++) tick((frame * 1000) / 60);
    // The first is drawn at once, before any frame.
    expect(times.length - 1).toBe(31);
    expect(times.at(-1)).toBeCloseTo(1);
  });

  it('stops out of sight, behind another window and when it goes away', () => {
    started();
    expect(frames).toHaveLength(1);
    onSight([{ isIntersecting: false }]);
    expect(frames).toHaveLength(0);
    onSight([{ isIntersecting: true }]);
    expect(frames).toHaveLength(1);
    hidden = true;
    document.dispatchEvent(new Event('visibilitychange'));
    expect(frames).toHaveLength(0);
    hidden = false;
    document.dispatchEvent(new Event('visibilitychange'));
    expect(frames).toHaveLength(1);
    stop();
    expect(frames).toHaveLength(0);
  });

  it('with reduced motion, one picture in which the drawing is whole', () => {
    const { times } = started(true);
    expect(times).toEqual([4]);
    expect(frames).toHaveLength(0);
  });
});
