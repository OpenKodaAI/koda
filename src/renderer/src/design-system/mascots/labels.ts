import { useTranslation } from 'react-i18next';
import type { MascotAccessory, MascotHue, MascotShape } from '@/domain';

/** Display names for mascot options, from the shared `common:mascot.*` strings. */
export interface MascotLabels {
  shape: (id: MascotShape) => string;
  hue: (id: MascotHue) => string;
  accessory: (id: MascotAccessory) => string;
}

export function useMascotLabels(): MascotLabels {
  const { t } = useTranslation('common');
  return {
    shape: (id) => t(`mascot.shapes.${id}`),
    hue: (id) => t(`mascot.hues.${id}`),
    accessory: (id) => t(`mascot.accessories.${id}`),
  };
}
