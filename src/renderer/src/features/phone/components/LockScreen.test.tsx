import { useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import { Dialog } from '@/design-system/primitives';
import { initI18n } from '@/shared/i18n';
import { LockScreen } from './LockScreen';

initI18n({}, 'en');

/** L24 §5.9: the lock is over everything that was open, for every way to read and use a screen. */

function App() {
  const [name, setName] = useState('');
  return (
    <>
      <p>A private message</p>
      <div aria-live="polite">Nova answered</div>
      <Dialog open onOpenChange={() => {}} title="Rename conversation">
        <input aria-label="Name" value={name} onChange={(event) => setName(event.target.value)} />
      </Dialog>
    </>
  );
}
const page = (locked: boolean) => (
  <>
    <App />
    {locked ? <LockScreen /> : null}
  </>
);
/** Nothing of it can be read, focused or pressed. */
const silent = (node: Element) => node.closest('[inert]') !== null;

it('R5571: covers an open dialog, takes the focus and gives everything back as it was', async () => {
  const pressed: string[] = [];
  const hear = (event: KeyboardEvent) => pressed.push(event.key);
  window.addEventListener('keydown', hear);
  const { rerender } = render(page(false));
  const name = await screen.findByRole('textbox', { name: 'Name' });
  name.focus();
  fireEvent.change(name, { target: { value: 'Plans' } });

  rerender(page(true));
  const unlock = await screen.findByRole('button', { name: 'Unlock' });
  await waitFor(() => expect(unlock).toHaveFocus());
  expect(screen.getByRole('dialog', { name: 'Koda is locked' })).toContainElement(unlock);
  expect(screen.queryByRole('dialog', { name: 'Rename conversation' })).toBeNull();
  // A live region stays out of `aria-hidden`, and `inert` takes it too.
  for (const text of ['A private message', 'Nova answered', 'Rename conversation'])
    expect(silent(screen.getByText(text))).toBe(true);
  expect(silent(unlock)).toBe(false);

  // What comes up later is beneath as well.
  const late = document.body.appendChild(document.createElement('div'));
  await waitFor(() => expect(late).toHaveAttribute('inert'));

  // Neither Escape nor a shortcut reaches the app.
  for (const key of ['Escape', 'k']) fireEvent.keyDown(unlock, { key, ctrlKey: key === 'k' });
  expect(pressed).toEqual([]);
  expect(unlock).toBeInTheDocument();

  rerender(page(false));
  await waitFor(() => expect(name).toHaveFocus());
  expect(name).toHaveValue('Plans');
  expect(document.querySelector('[inert]')).toBeNull();
  expect(screen.getByRole('dialog', { name: 'Rename conversation' })).toBeVisible();
  late.remove();
  window.removeEventListener('keydown', hear);
});
