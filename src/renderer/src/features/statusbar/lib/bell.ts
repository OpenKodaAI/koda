import type { MessageRef } from '@/domain';
import type { CoreInboxItem } from '@/services';

/** One row of the bell's popover. */
export interface BellRow {
  id: string;
  title: string;
  body: string;
  href: string;
  at: string;
  read: boolean;
  /** The screens' id of the agent the item is about, when it names one. */
  agentId?: string;
}

interface Mappers {
  translate: (ref: MessageRef) => string;
  agentId: (id: string) => string;
  route: (href: string) => string;
}

const text = (value: CoreInboxItem['title'], translate: Mappers['translate']) =>
  'raw' in value ? value.raw : translate(value);

/** The Core's latest inbox items (`inbox.latest`, L25 §3.1) as the bell's rows, newest first. */
export function toBellRows(items: readonly CoreInboxItem[], map: Mappers): BellRow[] {
  return items
    .map((item) => ({
      id: item.id,
      title: text(item.title, map.translate),
      body: item.body ? text(item.body, map.translate) : '',
      href: map.route(item.href),
      at: item.at,
      read: item.read,
      ...(item.agentId ? { agentId: map.agentId(item.agentId) } : {}),
    }))
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}
