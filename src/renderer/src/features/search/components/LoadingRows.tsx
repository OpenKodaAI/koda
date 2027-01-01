import { MascotLoader } from '@/design-system/mascots';

/** Shown while the search index loads. */
export function LoadingRows() {
  return <MascotLoader variant="inline" className="justify-center py-10" />;
}
