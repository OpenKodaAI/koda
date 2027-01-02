import { createContext, use } from 'react';
import type { ServiceItem } from '@/domain';

/** What every part of a card of a service needs to know about the card it is in. */
export interface ServiceCard {
  /** The name of the service, as people write it. */
  service: string;
  /** Where the card is: an action names the message and the place of the card in it. */
  messageId?: string;
  index?: number;
  /** Puts words in the composer. Absent where the conversation is only read. */
  compose?: (text: string) => void;
  /** The items are no longer at the service. */
  deleted: boolean;
}

export const ServiceCardContext = createContext<ServiceCard | null>(null);

export function useServiceCard(): ServiceCard {
  const card = use(ServiceCardContext);
  if (!card) throw new Error('useServiceCard must be used inside <ServiceBlock>.');
  return card;
}

export interface ServiceItemProps {
  item: ServiceItem;
  /** The only item of its card, which has the room to show more. */
  detail: boolean;
}

/** An item that is no longer at the service: nothing can be opened or done. */
export const isGone = (card: ServiceCard, item: ServiceItem) =>
  card.deleted || item.done?.action === 'delete';
