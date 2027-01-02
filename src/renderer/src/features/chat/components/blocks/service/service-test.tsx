import { render } from '@testing-library/react';
import { TooltipProvider } from '@/design-system/primitives';
import type { ServiceBlock as Block, ServiceItem } from '@/domain';
import { DataLayerProvider } from '@/services';
import type { Harness } from '@/services/data/test-harness';
import type { BlockContext } from '../types';
import { ServiceBlock } from './ServiceBlock';

/** A card with these items, as the Core adds it to a message. */
export const cardOf = (items: ServiceItem[], more: Partial<Block> = {}): Block => ({
  type: 'service',
  integrationId: 'gmail',
  toolCallId: 'call',
  outcome: 'found',
  items,
  ...more,
});

export function showCard(harness: Harness, block: Block, context: Partial<BlockContext> = {}) {
  return render(
    <TooltipProvider>
      <DataLayerProvider layer={harness.layer}>
        <ServiceBlock
          block={block}
          index={1}
          context={{ conversationId: 'dm-rune', compose: () => undefined, ...context }}
        />
      </DataLayerProvider>
    </TooltipProvider>,
  );
}
