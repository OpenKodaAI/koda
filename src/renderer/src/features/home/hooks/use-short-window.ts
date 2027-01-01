import { useEffect, useState } from 'react';

const QUERY = '(max-height: 800px)';

function matches(): boolean {
  return typeof window !== 'undefined' && !!window.matchMedia?.(QUERY).matches;
}

/** True on windows too short for the full lists; the columns then show fewer rows. */
export function useShortWindow(): boolean {
  const [short, setShort] = useState(matches);
  useEffect(() => {
    const media = window.matchMedia?.(QUERY);
    if (!media) return;
    const update = () => setShort(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  return short;
}
