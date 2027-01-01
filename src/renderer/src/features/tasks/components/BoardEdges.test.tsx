import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/design-system/primitives';
import { initI18n } from '@/shared/i18n';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import { BoardEdges } from './BoardEdges';

initI18n({ tasks: { en, 'pt-BR': ptBR } }, 'en');

/** A board of 1000px in a window of 400px. */
function board(width = 1000) {
  const element = document.createElement('div');
  Object.defineProperties(element, {
    clientWidth: { value: 400 },
    scrollWidth: { value: width },
  });
  element.scrollBy = vi.fn();
  render(
    <TooltipProvider>
      <BoardEdges scroller={{ current: element }} columns={4} />
    </TooltipProvider>,
  );
  const scrollTo = (left: number) =>
    act(() => {
      element.scrollLeft = left;
      element.dispatchEvent(new Event('scroll'));
    });
  return { element, scrollTo };
}
const edge = (name: string) => screen.queryByRole('button', { name });

it('shows on which side the board goes on, and moves along it (R5806)', () => {
  const { element, scrollTo } = board();
  expect(edge('Previous columns')).toBeNull();
  fireEvent.click(edge('Next columns')!);
  expect(element.scrollBy).toHaveBeenCalledWith(expect.objectContaining({ left: 320 }));
  scrollTo(300);
  expect(edge('Previous columns')).not.toBeNull();
  expect(edge('Next columns')).not.toBeNull();
  scrollTo(600);
  expect(edge('Next columns')).toBeNull();
});

it('has no edge when every column fits', () => {
  board(400);
  expect(edge('Next columns')).toBeNull();
  expect(edge('Previous columns')).toBeNull();
});
