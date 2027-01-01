import { isQuiet } from './QuietHours';

const hours = (start: number, end: number) =>
  Array.from({ length: 24 }, (_, hour) => hour).filter((hour) => isQuiet(hour, start, end));

it('R5812: marks the quiet hours, also across midnight, and the whole day when the ends meet', () => {
  expect(hours(9, 12)).toEqual([9, 10, 11]);
  expect(hours(22, 7)).toEqual([0, 1, 2, 3, 4, 5, 6, 22, 23]);
  expect(hours(8, 8)).toHaveLength(24);
});
