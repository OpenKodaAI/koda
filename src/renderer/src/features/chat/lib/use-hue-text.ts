import { mascotHueColor } from '@/design-system/mascots';
import type { MascotHue } from '@/domain';
import { resolveTheme, usePreferences } from '@/shared/preferences';

/** An agent's hue as a text color that stays readable on the current theme. */
export function useHueText(hue: MascotHue | undefined): string | undefined {
  const theme = usePreferences((state) => state.theme);
  if (hue === undefined) return undefined;
  const light = resolveTheme(theme) === 'light';
  return mascotHueColor(hue, light ? { l: 0.5, c: 0.15 } : { l: 0.78, c: 0.13 });
}
