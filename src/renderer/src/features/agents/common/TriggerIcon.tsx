import { CalendarClock, Webhook, Zap, type LucideProps } from 'lucide-react';
import type { RoutineTrigger } from '@/domain';

export interface TriggerIconProps extends LucideProps {
  kind: RoutineTrigger['kind'];
}

/** Schedule → CalendarClock, event → Zap, webhook → Webhook. */
export function TriggerIcon({ kind, ...props }: TriggerIconProps) {
  const Icon = kind === 'schedule' ? CalendarClock : kind === 'event' ? Zap : Webhook;
  return <Icon aria-hidden {...props} />;
}
