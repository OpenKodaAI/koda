import { useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { create } from 'zustand';

/** Places kept: enough to step over a few neighbouring pages, not a history. */
const KEPT = 8;

/** The last places of each top page (`/chat/nova`, `/tasks?view=list`), the newest first. */
const usePlaces = create<{ places: string[] }>()(() => ({ places: [] }));

const top = (place: string) => `/${place.split(/[/?#]/)[1] ?? ''}`;

/** The shell notes where the person is, so a page that was opened from anywhere can lead back. */
export function useRecordPlace(): void {
  const { pathname, search } = useLocation();
  useEffect(() => {
    const place = `${pathname}${search}`;
    usePlaces.setState(({ places }) => ({
      places: [place, ...places.filter((one) => top(one) !== top(place))].slice(0, KEPT),
    }));
  }, [pathname, search]);
}

/**
 * Leads back to where the person was before a page such as Settings, however many of its sections
 * they read in between. `inside` are the top pages that belong together with it.
 */
export function useWayBack(inside: readonly string[], fallback: string): () => void {
  const navigate = useNavigate();
  const place = usePlaces((state) => state.places.find((one) => !inside.includes(top(one))));
  return () => void navigate(place ?? fallback);
}
