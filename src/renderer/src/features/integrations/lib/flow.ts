import type { IntegrationConnectEvent } from '@/services/integrations';
import type { StreamFrame } from '@/services/data/streams';
export type FlowEvent = IntegrationConnectEvent | { state: 'interrupted' };
export function terminal(event: FlowEvent) {
  return ['completed', 'failed', 'cancelled', 'interrupted'].includes(event.state);
}
export function receiveFlow(receive: (event: FlowEvent) => void) {
  let finished = false;
  return (frame: StreamFrame) => {
    if (finished || frame.type === 'heartbeat') return;
    if (frame.type !== 'items') {
      finished = true;
      receive({ state: 'interrupted' });
      return;
    }
    for (const event of frame.items as IntegrationConnectEvent[]) {
      finished = terminal(event);
      receive(event);
      if (finished) break;
    }
  };
}
