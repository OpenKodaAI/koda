import { Badge } from '@/design-system/primitives';
import type { ServiceItem } from '@/domain';

/** The state in the words of the service, with its colour as a dot. */
export function ItemState({ state }: { state: NonNullable<ServiceItem['state']> }) {
  return (
    <Badge tone={state.tone} dot>
      {state.label}
    </Badge>
  );
}
