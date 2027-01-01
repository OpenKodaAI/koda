import { fireEvent, render, screen } from '@testing-library/react';
import { Link, MemoryRouter, useLocation } from 'react-router';
import { expect, it } from 'vitest';
import { useRecordPlace, useWayBack } from './way-back';

function Shell() {
  useRecordPlace();
  const { pathname, search } = useLocation();
  const back = useWayBack(['/settings'], '/home');
  return (
    <>
      <output>{pathname + search}</output>
      {['/tasks?view=list', '/settings/general', '/settings/git'].map((to) => (
        <Link key={to} to={to}>
          {to}
        </Link>
      ))}
      <button onClick={back}>back</button>
    </>
  );
}

it('R5773: leads back to the page before the settings, whatever sections were read', () => {
  render(
    <MemoryRouter initialEntries={['/settings/general']}>
      <Shell />
    </MemoryRouter>,
  );
  const go = (name: string) => fireEvent.click(screen.getByText(name));
  const place = () => screen.getByRole('status').textContent;
  go('back');
  expect(place()).toBe('/home');
  go('/tasks?view=list');
  go('/settings/general');
  go('/settings/git');
  go('back');
  expect(place()).toBe('/tasks?view=list');
});
