/** The inbox (L25 §2.2, §3, §4.1, §5.4–§5.7): the M1 shell and, at M3, the needs-you producers (R106). */
export { accountNotice } from './producers/connections';
export { PERMISSION_KEY } from './producers/computer';
export { INTEGRITY_KEY } from './producers/upkeep';
export { createInbox } from './service';
export { mentionsUser } from './mentions';
export { mentionItem } from './producers/mentions';
export type { InboxDeps } from './context';
export { MessageKeySchema, NewInboxItemSchema } from './item-input';
export type * from './ports';
export type { DeferredLookup } from './rows';
export { createNeedsYou, type NeedsYouFacade, type NeedsYouService } from './needs-you';
export type {
  ApprovalSnapshot,
  DeferredWrite,
  DeferredWriteSource,
  HeldPush,
  HeldPushSource,
  InboxConsumerDeps,
  InboxConsumers,
  InboxSources,
  MentionFacts,
  NamedIn,
  RunSnapshot,
  NoticeFacts,
  UpkeepFacts,
  WorkFacts,
} from './producers/ports';
