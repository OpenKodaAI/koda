import { formatAudioTime, nextSpeed, playedBars } from './audio';

describe('audio helpers', () => {
  it('formats time as m:ss', () => {
    expect(formatAudioTime(0)).toBe('0:00');
    expect(formatAudioTime(7.9)).toBe('0:07');
    expect(formatAudioTime(47)).toBe('0:47');
    expect(formatAudioTime(125)).toBe('2:05');
    expect(formatAudioTime(3725)).toBe('1:02:05');
    expect(formatAudioTime(-3)).toBe('0:00');
  });

  it('cycles playback speed', () => {
    expect(nextSpeed(1)).toBe(1.5);
    expect(nextSpeed(1.5)).toBe(2);
    expect(nextSpeed(2)).toBe(1);
  });

  it('counts the bars behind the playhead', () => {
    expect(playedBars(48, 0, 47)).toBe(0);
    expect(playedBars(48, 23.5, 47)).toBe(24);
    expect(playedBars(48, 60, 47)).toBe(48);
  });
});
