/**
 * The words of the card of a service in the chat (L08 §9.4). Plain constants: the renderer draws
 * one component for each kind and imports these without Zod.
 */

/** What an item of a card is. Every kind has its own drawing. */
export const SERVICE_ITEM_KINDS = [
  /** A mail, or a message in a chat. */
  'message',
  'event',
  'file',
  /** A ticket, a task, a card of a board, an issue or a pull request. */
  'issue',
  /** A page of a wiki or a document. */
  'page',
  'design',
  /** A deployment, a build or a pipeline. */
  'deployment',
  /** An error, an incident or a monitor. */
  'alert',
  /** Something with an amount: an invoice, a price, an order, a coupon. */
  'payment',
  'contact',
  'product',
  'video',
  /** A picture, a video, a sound or a model that the service made. */
  'media',
  /** Rows of a database. */
  'rows',
  /** Anything else with a name: a repository, a container, a model, an automation. */
  'resource',
] as const;
export type ServiceItemKind = (typeof SERVICE_ITEM_KINDS)[number];

/** What happened to the items of a card. */
export const SERVICE_OUTCOMES = ['found', 'created', 'changed', 'sent', 'deleted'] as const;
export type ServiceOutcome = (typeof SERVICE_OUTCOMES)[number];

/** What the person can have done to an item with a click. */
export const SERVICE_ACTIONS = [
  'reply',
  'send',
  'archive',
  'comment',
  'note',
  'complete',
  'resolve',
  'acknowledge',
  'redeploy',
  'promote',
  'restart',
  'share',
  'accept',
  'decline',
  'cancel',
  'delete',
] as const;
export type ServiceAction = (typeof SERVICE_ACTIONS)[number];

/** These need words of the person. */
export const SERVICE_TEXT_ACTIONS: readonly ServiceAction[] = ['reply', 'comment', 'note'];
/** An item that got one of these does not offer it again. */
export const SERVICE_ONCE_ACTIONS: readonly ServiceAction[] = [
  'send',
  'archive',
  'complete',
  'resolve',
  'acknowledge',
  'accept',
  'decline',
  'cancel',
  'delete',
];
/** These cannot be taken back, or others see them at once: the person confirms first. */
export const SERVICE_CONFIRMED_ACTIONS: readonly ServiceAction[] = [
  'send',
  'redeploy',
  'promote',
  'restart',
  'decline',
  'cancel',
  'delete',
];

export const SERVICE_PERSON_ROLES = [
  'from',
  'to',
  'assignee',
  'owner',
  'author',
  'attendee',
  'customer',
] as const;
export type ServicePersonRole = (typeof SERVICE_PERSON_ROLES)[number];

/** Items in one card. What a search finds beyond them is counted in `more`. */
export const SERVICE_ITEMS_MAX = 20;
export const SERVICE_ACTION_TEXT_MAX = 8_000;
