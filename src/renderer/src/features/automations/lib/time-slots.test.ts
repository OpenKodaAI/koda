import { timeSlots } from './schedule';

describe('timeSlots', () => {
  it('offers every half hour of the day', () => {
    const slots = timeSlots();
    expect(slots).toHaveLength(48);
    expect(slots[0]).toBe(0);
    expect(slots[47]).toBe(23 * 60 + 30);
  });

  it('keeps a saved time that falls between the half hours', () => {
    const slots = timeSlots(9 * 60 + 5);
    expect(slots).toHaveLength(49);
    expect(slots.indexOf(545)).toBe(slots.indexOf(540) + 1);
  });
});
