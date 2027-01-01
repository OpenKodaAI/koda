import { expect, it } from 'vitest';

it('L30 AC 23: renderer tests run with the jsdom window and document', () => {
  expect(window.navigator.userAgent).toContain('jsdom/');
  expect(document.defaultView).toBe(window);
  expect(document.createElement('button')).toBeInstanceOf(window.HTMLButtonElement);
});
