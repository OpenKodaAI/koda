import type { ServiceBlockEntity, ServiceItemEntity } from '@koda/contracts/entities/service-card';
import type { ServiceAction, ServiceItemKind, ServiceOutcome } from '@koda/contracts/service-cards';

export type Item = ServiceItemEntity;
export type Card = ServiceBlockEntity;
export type Args = Readonly<Record<string, unknown>>;

/**
 * The facts of an item that are read by name. Each has the names that services commonly give it
 * (`names.ts`), and a rule can put the exact path of one service before them.
 */
export type Fact =
  | 'ref'
  | 'title'
  | 'url'
  | 'text'
  | 'image'
  | 'state'
  | 'key'
  | 'place'
  | 'from'
  | 'to'
  | 'assignee'
  | 'owner'
  | 'author'
  | 'attendee'
  | 'customer'
  | 'labels'
  | 'priority'
  | 'at'
  | 'until'
  | 'allDay'
  | 'dueAt'
  | 'location'
  | 'joinUrl'
  | 'unread'
  | 'read'
  | 'attachments'
  | 'mime'
  | 'sizeBytes'
  | 'folder'
  | 'branch'
  | 'commit'
  | 'count'
  | 'users'
  | 'views'
  | 'likes'
  | 'durationSeconds'
  | 'amount'
  | 'currency'
  | 'stock'
  | 'email'
  | 'phone'
  | 'company'
  | 'media'
  | 'progress';

/** Paths in an answer: `a.b`, and `a[].b` for the same fact of every entry of a list. */
export type Paths = Partial<Record<Fact, readonly string[]>>;

export interface CardRule {
  kind: ServiceItemKind;
  /** Without it, `found`. */
  outcome?: ServiceOutcome;
  /** Where the items are, when it is not a place that every answer is searched in. */
  list?: readonly string[];
  /** Read before the common names. */
  paths?: Paths;
  /** Read from the arguments of the call, for what the answer does not say. */
  args?: Paths;
  /** What an action needs beside the id of the item. `args.` reads the call. */
  data?: Readonly<Record<string, readonly string[]>>;
  /** The page of the item at the service, when the answer does not name it. */
  page?(item: { ref: string; args: Args; record: unknown }): string | undefined;
  /** An answer in words is the text of one item. */
  prose?: true;
  /** What an item without any words is called: a proper name, as the Core writes no prose. */
  named?: string;
  /** Amounts in the smallest unit of their currency, as payment services send them. */
  cents?: true;
  /** Rows of a database instead of items. */
  rows?: true;
}

/** An item that an action can be done to. */
export type ActionItem = Item & { ref: string; data: Readonly<Record<string, string>> };

export interface ActionRule {
  action: ServiceAction;
  /** The tool of the same integration that does it. */
  tool: string;
  /** Its arguments. Null: not for this item. */
  args(item: ActionItem, text: string): Record<string, unknown> | null;
  /** What the answer adds to the item, such as the address of a link that was made. */
  after?(answer: unknown): Partial<Pick<Item, 'url' | 'state'>>;
}

export interface ServiceCards {
  /** The hosts that Koda loads a picture from without a click. A dot first: any host under it. */
  pictures?: readonly string[];
  /** Links to these are items, when the answer is prose. */
  pages?: readonly string[];
  tools: Readonly<Record<string, CardRule>>;
  actions?: Partial<Record<ServiceItemKind, readonly ActionRule[]>>;
}

export interface CardInput {
  integrationId: string;
  accountId: string | null;
  tool: string;
  args: Args;
  /** What the tool answered, as the service sent it. */
  value: unknown;
  toolCallId: string;
}
