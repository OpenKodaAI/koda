import { needsTabStop, overflows } from './use-scroll-focusable';

function box(size: {
  scrollWidth: number;
  clientWidth: number;
  scrollHeight: number;
  clientHeight: number;
}) {
  const element = document.createElement('div');
  for (const [key, value] of Object.entries(size)) {
    Object.defineProperty(element, key, { value });
  }
  return element;
}

describe('overflows', () => {
  it('is false when the content fits', () => {
    expect(
      overflows(box({ scrollWidth: 100, clientWidth: 100, scrollHeight: 40, clientHeight: 40 })),
    ).toBe(false);
  });

  it('detects horizontal and vertical overflow', () => {
    expect(
      overflows(box({ scrollWidth: 160, clientWidth: 100, scrollHeight: 40, clientHeight: 40 })),
    ).toBe(true);
    expect(
      overflows(box({ scrollWidth: 100, clientWidth: 100, scrollHeight: 90, clientHeight: 40 })),
    ).toBe(true);
  });
});

describe('needsTabStop', () => {
  const size = { scrollWidth: 160, clientWidth: 100, scrollHeight: 40, clientHeight: 40 };

  it('is true for an overflowing region with only static content', () => {
    const element = box(size);
    element.append(document.createElement('p'));
    expect(needsTabStop(element)).toBe(true);
  });

  it('is false when the region already holds something focusable', () => {
    const element = box(size);
    element.append(document.createElement('button'));
    expect(needsTabStop(element)).toBe(false);
  });
});
