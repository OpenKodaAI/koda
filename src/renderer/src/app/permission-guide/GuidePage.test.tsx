import { act, createEvent, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { GuideBridge, GuideView } from '@koda/contracts/desktop-ipc';
import { usePreferences } from '@/shared/preferences';
import { GuidePage } from './GuidePage';

const view: GuideView = {
  ...{ locale: 'pt-BR', theme: 'light', still: true, phase: 'ask', way: 'drag', side: 'right' },
  title: 'Deixe o Koda ver a tela',
  reason: 'Por quê',
  how: 'Arraste o Koda',
  note: null,
  steps: { at: 2, of: 2, label: 'Etapa 2 de 2' },
  app: { name: 'Koda', icon: 'data:image/png;base64,AA==', hint: 'Me arraste' },
  buttons: [
    { act: 'finder', label: 'Mostrar no Finder', main: false },
    { act: 'skip', label: 'Agora não', main: false },
  ],
  closeLabel: 'Fechar',
};

function fixture() {
  let say: (view: GuideView) => void = () => undefined;
  const bridge = {
    onView: vi.fn<GuideBridge['onView']>((listener) => {
      say = listener;
      return () => undefined;
    }),
    act: vi.fn<GuideBridge['act']>(),
    height: vi.fn<GuideBridge['height']>(),
  };
  render(<GuidePage bridge={bridge} />);
  return { bridge, say: (next: GuideView) => act(() => say(next)) };
}
const before = usePreferences.getState();
afterEach(() => usePreferences.setState(before));

it('shows nothing of its own, and then what main sends', () => {
  const { say, bridge } = fixture();
  expect(screen.queryByRole('heading')).toBeNull();
  say(view);
  expect(screen.getByRole('heading', { name: view.title })).toBeVisible();
  // A screen reader hears each step, although the window never takes the focus.
  expect(screen.getByRole('status')).toHaveTextContent('Arraste o Koda');
  expect(screen.getByRole('img', { name: 'Etapa 2 de 2' })).toBeVisible();
  const html = document.documentElement;
  expect(html).toHaveAttribute('lang', 'pt-BR');
  expect(html.dataset).toMatchObject({ theme: 'light', motion: 'reduced' });
  expect(usePreferences.getState().reduceMotion).toBe(true);
  expect(bridge.height).toHaveBeenCalled();
});

it('answers each button with its word, and Escape with the end', () => {
  const { say, bridge } = fixture();
  say(view);
  fireEvent.click(screen.getByRole('button', { name: 'Mostrar no Finder' }));
  fireEvent.click(screen.getByRole('button', { name: 'Agora não' }));
  fireEvent.click(screen.getByRole('button', { name: 'Fechar' }));
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(bridge.act.mock.calls.flat()).toEqual(['finder', 'skip', 'close', 'close']);
});

it('leaves the drag to main, which knows the file', () => {
  const { say, bridge } = fixture();
  say(view);
  const app = screen.getByTestId('guide-app');
  const drag = createEvent.dragStart(app);
  fireEvent(app, drag);
  expect(drag.defaultPrevented).toBe(true);
  expect(bridge.act.mock.calls).toEqual([['drag']]);
});

it('offers no app where the page takes none', () => {
  const { say } = fixture();
  say({ ...view, way: 'switch', app: null });
  expect(screen.queryByTestId('guide-app')).toBeNull();
  say({ ...view, phase: 'given', how: null, app: null, buttons: [] });
  expect(screen.getAllByRole('button')).toHaveLength(1);
});
