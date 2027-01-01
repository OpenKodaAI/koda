import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { isLeading, onReveal, revealRequest } from './reveal';

const scrolled: [string | null, ScrollIntoViewOptions][] = [];

beforeEach(() => {
  vi.useFakeTimers();
  scrolled.length = 0;
  Element.prototype.scrollIntoView = function (this: Element, options) {
    scrolled.push([this.id, options as ScrollIntoViewOptions]);
  };
});
afterEach(() => {
  vi.runAllTimers();
  vi.useRealTimers();
  document.body.replaceChildren();
});

const request = '<p id="ask" data-request="dec_1"></p>';

it('holds the transcript on the way to a request, and looks again when it is there', () => {
  document.body.innerHTML = request;
  const missing = vi.fn();
  expect(isLeading()).toBe(false);
  revealRequest('msg_1', 'dec_1', missing);
  expect(scrolled).toEqual([['ask', { block: 'center', behavior: 'smooth' }]]);
  expect(isLeading()).toBe(true);
  // Rows above it were drawn meanwhile: it is brought into view if it is not.
  document.dispatchEvent(new Event('scrollend'));
  expect(isLeading()).toBe(false);
  expect(scrolled.at(-1)).toEqual(['ask', { block: 'nearest', behavior: 'auto' }]);
  expect(missing).not.toHaveBeenCalled();
});

it('lets go without a `scrollend`', () => {
  document.body.innerHTML = request;
  revealRequest('msg_1', 'dec_1', vi.fn());
  vi.advanceTimersByTime(1200);
  expect(isLeading()).toBe(false);
});

it('waits for a message that is not drawn, then jumps to its request', () => {
  const off = onReveal((id) => {
    document.body.innerHTML = `<div id="row" data-message-id="${id}">${request}</div>`;
    return true;
  });
  revealRequest('msg_1', 'dec_1', vi.fn());
  vi.advanceTimersByTime(40);
  expect(scrolled.at(-1)).toEqual(['ask', { block: 'center', behavior: 'auto' }]);
  off();
});

it('says when the transcript does not have it', () => {
  const missing = vi.fn();
  revealRequest('msg_1', 'dec_1', missing);
  expect(missing).toHaveBeenCalledOnce();
  expect(isLeading()).toBe(false);
});

describe('the card of a request', () => {
  const place = (cardHeight: number) => {
    document.body.innerHTML =
      '<div data-radix-scroll-area-viewport><div data-request-card><div data-request="dec_1"></div></div></div>';
    const at = (selector: string) => document.querySelector<HTMLElement>(selector)!;
    const size = (element: HTMLElement, value: number) =>
      Object.defineProperty(element, 'clientHeight', { value });
    size(at('[data-radix-scroll-area-viewport]'), 500);
    size(at('[data-request-card]'), cardHeight);
    const led: Element[] = [];
    vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) {
      led.push(this);
    });
    revealRequest(undefined, 'dec_1', () => undefined, true);
    return { led, card: at('[data-request-card]'), answers: at('[data-request]') };
  };

  it('is led to whole when it fits, so the question shows with its answers', () => {
    const { led, card } = place(400);
    expect(led[0]).toBe(card);
  });

  it('gives its answers the view when it is higher', () => {
    const { led, answers } = place(900);
    expect(led[0]).toBe(answers);
  });
});
