import { useLayoutEffect } from 'react';
import { Outlet, useLocation } from 'react-router';
import { showed } from './shown-route';

/**
 * Around every screen. The router changes its address first and keeps the old screen while the new
 * one renders, so only a commit tells which one a person sees.
 */
export function ShownRoute() {
  const { pathname } = useLocation();
  useLayoutEffect(() => showed(pathname), [pathname]);
  return <Outlet />;
}
