import { expressions } from './expressions';
import { performances, SPEAKING, speakingPhrase } from './performances';
import { seededRandom } from './seed';

describe('speaking performance', () => {
  const phrases = Array.from({ length: 60 }, (_, i) => speakingPhrase(seededRandom(`talk-${i}`)));

  it('is a phrase of uneven syllables on the talking spring, then a pause', () => {
    for (const phrase of phrases) {
      const syllables = phrase.filter(
        (step) =>
          step.spring === 'talk' && step.eyes[0].height < expressions.neutral[0].height * 0.95,
      );
      expect(syllables.length).toBeGreaterThanOrEqual(SPEAKING.syllables[0]);
      expect(syllables.length).toBeLessThanOrEqual(SPEAKING.syllables[1]);
      for (const step of syllables) {
        expect(step.hold).toBeGreaterThanOrEqual(SPEAKING.syllableHold[0]);
        expect(step.hold).toBeLessThanOrEqual(SPEAKING.syllableHold[1]);
      }
      // Not a metronome: syllables in one phrase last different times.
      expect(new Set(syllables.map((step) => Math.round(step.hold / 10))).size).toBeGreaterThan(1);
      // Every phrase ends looking back at the listener, on a soft spring, for a real pause.
      const last = phrase.at(-1)!;
      expect(last.eyes).toEqual(expressions.neutral);
      expect(last.spring).toBe('soft');
      expect(last.hold).toBeGreaterThanOrEqual(SPEAKING.pauseHold[0]);
    }
  });

  it('varies phrase length and now and then blinks, smiles or glances away', () => {
    expect(new Set(phrases.map((phrase) => phrase.length)).size).toBeGreaterThan(3);
    const all = phrases.flat();
    expect(all.some((step) => step.spring === 'blink')).toBe(true);
    const smiles = all.filter((step) => step.eyes[0].rotation < -5);
    expect(smiles.length).toBeGreaterThan(0);
    const glances = all.filter(
      (step) => step.spring === 'soft' && Math.abs(step.eyes[0].x - expressions.neutral[0].x) > 1.5,
    );
    expect(glances.length).toBeGreaterThan(0);
  });

  it('is what the speaking mood plays', () => {
    const steps = performances.speaking.next(seededRandom('x'));
    expect(steps).toEqual(speakingPhrase(seededRandom('x')));
  });
});
