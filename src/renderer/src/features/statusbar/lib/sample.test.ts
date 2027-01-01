import { isStaleSample, sampleAt } from './sample';

const AT = '2026-07-20T12:00:00.000Z';
const after = (seconds: number) => Date.parse(AT) + seconds * 1_000;

describe('the age of a machine sample (L22 §4.1)', () => {
  it('is old after 45 s behind a visible bar and after 30 s in the open popover', () => {
    expect(isStaleSample(AT, after(45), false)).toBe(false);
    expect(isStaleSample(AT, after(46), false)).toBe(true);
    expect(isStaleSample(AT, after(30), true)).toBe(false);
    expect(isStaleSample(AT, after(31), true)).toBe(true);
  });
  it('is never old when there was no sample: that is unknown already', () => {
    expect(isStaleSample(null, after(900), false)).toBe(false);
  });
  it('turns an old sample into unknown and keeps its time', () => {
    const sample = { memoryBytes: 10, cpuPercent: 2, processes: [], sampledAt: AT };
    expect(sampleAt(sample, after(10), false)).toBe(sample);
    expect(sampleAt(sample, after(60), false)).toEqual({
      memoryBytes: null,
      cpuPercent: null,
      processes: null,
      sampledAt: AT,
    });
  });
});
