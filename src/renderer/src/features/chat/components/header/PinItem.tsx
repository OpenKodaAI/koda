import { Pin, PinOff } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { MenuItem } from '@/design-system/primitives';
import type { usePinned } from './use-pinned';

/** Pin or unpin, in the menu of a conversation; the sidebar shows which ones are pinned. */
export function PinItem({ pin }: { pin: ReturnType<typeof usePinned> }) {
  const { t } = useTranslation('chat');
  const Icon = pin.pinned ? PinOff : Pin;
  return (
    <MenuItem icon={<Icon strokeWidth={1.75} />} onSelect={pin.toggle}>
      {t(pin.pinned ? 'header.unpin' : 'header.pin')}
    </MenuItem>
  );
}
