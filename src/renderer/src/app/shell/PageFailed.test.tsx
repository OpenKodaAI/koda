import { fireEvent, render, screen } from '@testing-library/react';
import { createMemoryRouter, Link, Outlet, RouterProvider, type RouteObject } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { initI18n } from '@/shared/i18n';
import { routes } from '../router';
import { PageFailed } from './PageFailed';

afterEach(() => vi.restoreAllMocks());

let broken = true;
function Page() {
  if (broken) throw new Error('a page that cannot render');
  return <p>The page</p>;
}

const open = (locale: 'en' | 'pt-BR') => {
  broken = true;
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  initI18n({}, locale);
  const frame = (
    <>
      <nav>
        <Link to="/other">Other</Link>
      </nav>
      <Outlet />
    </>
  );
  const children: RouteObject[] = [
    { path: '/', element: <Page /> },
    { path: '/other', element: <p>Another page</p> },
  ];
  const router = createMemoryRouter([
    { element: frame, children: [{ errorElement: <PageFailed />, children }] },
  ]);
  render(<RouterProvider router={router} />);
};

it('L30 §6: a page that throws leaves the frame, and "Try again" renders it anew', async () => {
  open('en');
  expect(await screen.findByRole('alert')).toHaveTextContent('This page stopped working');
  expect(document.body).not.toHaveTextContent('a page that cannot render');
  expect(screen.getByRole('button', { name: 'Reload' })).toBeEnabled();
  broken = false;
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('The page')).toBeInTheDocument();
});

it('L30 §6: another page of the frame opens after one that threw', async () => {
  open('pt-BR');
  expect(await screen.findByRole('alert')).toHaveTextContent('Esta página parou de funcionar');
  fireEvent.click(screen.getByRole('link', { name: 'Other' }));
  expect(await screen.findByText('Another page')).toBeInTheDocument();
  expect(screen.queryByRole('alert')).toBeNull();
});

it('L30 §6: the frame and its pages each have one', () => {
  const [root] = routes;
  expect(root?.errorElement).toBeDefined();
  expect(root?.children?.[0]?.children?.[0]?.errorElement).toBeDefined();
});
