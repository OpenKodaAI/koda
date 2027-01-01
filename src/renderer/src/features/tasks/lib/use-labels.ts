import { useCallback } from 'react';
import { useLabels } from '../store/use-team-workflow';
import { labelHue } from './meta';

/** Hue of a label by name: the catalogue's colour, or a stable fallback for unknown names. */
export function useLabelHue(): (name: string) => number {
  const labels = useLabels();
  return useCallback((name: string) => labelHue(name, labels), [labels]);
}
