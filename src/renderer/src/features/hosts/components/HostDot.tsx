import { Laptop } from 'lucide-react';
import { conceptIcons } from '@/design-system/icons';
import { StatusDot } from '@/design-system/primitives';
import type { HostView } from '@/services';
import { hostState, hostTone, isMoving } from '../lib/state';

/** The dot of a host. It is decoration: the state is always said in words next to it. */
export function HostDot({ host }: { host: Pick<HostView, 'kind' | 'linkState' | 'status'> }) {
  const state = hostState(host);
  return <StatusDot tone={hostTone(state)} pulse={isMoving(state)} />;
}

/** The computer itself with its dot on the corner, for a list of computers. */
export function HostMark(props: Parameters<typeof HostDot>[0]) {
  const Icon = props.host.kind === 'local' ? Laptop : conceptIcons.host;
  return (
    <span aria-hidden className="relative flex size-8 shrink-0 items-center justify-center">
      <Icon strokeWidth={1.75} className="size-5 text-fg-secondary" />
      <span className="absolute right-0.5 bottom-0.5 flex rounded-full bg-surface p-0.5">
        <HostDot {...props} />
      </span>
    </span>
  );
}
