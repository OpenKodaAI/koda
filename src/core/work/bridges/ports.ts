import type { Readable } from 'node:stream';
import type {
  BridgeDropReason,
  BridgeState,
  WhatsappTemplate,
} from '@koda/contracts/entities/chat-bridge';
import type { EventPayload } from '@koda/contracts/events';
import type { ChangeFeed, Db, EventPublisher, WorkEvents, WriteTx } from '../../db';
import type { BridgeUpdate, DeliveryResult, OpenResult } from '../../engine';
import type { InboxService } from '../../inbox';
import type { Clock, Logger } from '../../kernel';
import type { SocketTransport } from '../../provider-net';
import type { BridgeAttachments } from '../../uploads';

/** What the chat bridges need and what a vendor's transport implements (L18 §5.14). */

export const VENDORS = ['telegram', 'discord', 'whatsapp'] as const;
export type BridgeVendor = (typeof VENDORS)[number];

/** A file as the vendor names it. Nothing is fetched before a run is certain to start. */
export interface ChatFile {
  /** What the transport fetches it by. */
  ref: string;
  name: string;
  /** Null when the vendor did not say. The bytes are counted in both cases. */
  size: number | null;
  voice: boolean;
}

export interface ChatMessage {
  chatId: string;
  messageId: string;
  senderId: string;
  senderName: string;
  /** More than one person can read and write here. */
  group: boolean;
  text: string;
  files: readonly ChatFile[];
  /** The vendor's time, in ms. */
  sentAt: number;
}

export interface Cursor {
  channel: string;
  position: string;
}

/** Where a reply goes: the chat and the sender of one delivery. */
export interface ReplyTarget {
  chatId: string;
  senderId: string;
  messageId: string;
}

export interface OutgoingFile {
  name: string;
  mime: string;
  size: number;
  stream: Readable;
}

export interface HistoryLine {
  messageId: string;
  senderId: string;
  senderName: string;
  text: string;
}

export interface VendorCall {
  path: string;
  method?: 'GET' | 'POST';
  json?: unknown;
  form?: FormData;
  signal: AbortSignal;
}

export interface VendorAnswer {
  status: number;
  retryAfter: number | null;
  body: unknown;
}

/** The API of one account. Its credential is added behind this port and never returned by a call. */
export interface VendorApi {
  /**
   * Every status is an answer. A failure before anything left this computer is `net.unreachable`;
   * once a POST may have arrived without an answer it is `run.outcome_unknown`.
   */
  call(call: VendorCall): Promise<VendorAnswer>;
  /** Streams a file from the vendor's own file host. Never follows a redirect. */
  fetch(ref: string, maxBytes: number, signal: AbortSignal): Promise<Readable>;
  /** For the first frame of a socket that takes the token inside it. */
  token(signal: AbortSignal): Promise<string>;
}

export interface TransportHost {
  accountId: string;
  /** The vendor's id of the bot or number. */
  externalId: string;
  api: VendorApi;
  sockets: Pick<SocketTransport, 'open'>;
  clock: Clock;
  logger: Logger;
  /** From 0 up to 1. */
  random(): number;
  /** Stores the messages together with the positions behind them. */
  receive(messages: readonly ChatMessage[], cursors?: readonly Cursor[]): void;
  cursor(channel: string): string | null;
  /** The chats in which a paired person wrote, the newest first. */
  chats(): readonly string[];
  /** WhatsApp's way in: a public address and a signed delivery on it. */
  webhook(): 'verified' | 'waiting' | 'none';
  state(state: BridgeState): void;
  readsGroupMessages(reads: boolean): void;
  /** The vendor refused the credential: the account's own check decides what it is. */
  rejected(): void;
}

export interface Transport {
  /** Longest text of one message, as the vendor counts it. */
  textLimit: number;
  /** Keeps the connection until the signal ends it, or returns once only a person can repair it. */
  run(signal: AbortSignal): Promise<void>;
  /** Takes Markdown and writes it in the marks that the vendor has. */
  send(target: ReplyTarget, text: string, signal: AbortSignal): Promise<void>;
  sendFile(target: ReplyTarget, file: OutgoingFile, signal: AbortSignal): Promise<void>;
  fileLimit(mime: string): number;
  /** Largest file that the vendor hands to a bot. */
  downloadMax: number;
  /** Where the vendor keeps a file now and its real size. */
  file(file: ChatFile, signal: AbortSignal): Promise<{ size: number; ref: string }>;
  /** What was written before the message, oldest first. Absent: the vendor has no such call. */
  history?(message: ChatMessage, signal: AbortSignal): Promise<HistoryLine[]>;
  /** The vendor only takes an approved template once this time passed since the person wrote. */
  template?: {
    windowMs: number;
    /** `whole`: the template carried all of it. `null`: it cannot be filled or is not approved. */
    send(
      target: ReplyTarget,
      template: WhatsappTemplate,
      text: string,
      signal: AbortSignal,
    ): Promise<'whole' | 'part' | null>;
  };
}

export interface BridgeAccount {
  id: string;
  vendor: BridgeVendor;
  externalId: string;
  connected: boolean;
  /** Another value after the account was connected again. */
  revision: string;
  /** The agent the account is bound to (L16 account access). Null: nobody answers. */
  agentId: string | null;
}

/** A file of the final reply: what the message links to, or what the run wrote. */
export interface ReplyFile {
  blobId: string;
  name: string;
  mime: string;
  size: number;
  createdInRun: boolean;
}

export interface BridgeEngine {
  open(input: BridgeUpdate, tx?: WriteTx): OpenResult;
  deliver(input: BridgeUpdate, tx?: WriteTx): DeliveryResult;
  /** Archives the sender's conversations and ends their runs after the commit. */
  close(tx: WriteTx, match: { accountId: string; senderId?: string; chatId?: string }): void;
  disconnect(tx: WriteTx, accountId: string): void;
}

export interface BridgesDeps {
  db: Db;
  clock: Clock;
  feed: ChangeFeed;
  publisher: EventPublisher;
  logger: Logger;
  inbox: Pick<InboxService, 'add'>;
  workEvents: WorkEvents;
  accounts: { get(id: string): BridgeAccount | undefined; list(): readonly BridgeAccount[] };
  agents: { get(id: string): { name: string; anyone: boolean } | undefined };
  engine: BridgeEngine;
  /** ISO time of the present engagement, or null while agents may work. */
  engagedAt(): string | null;
  /** The runtime of the agent that no owner allowed for outsiders yet (L10 §5.5.1). */
  unacknowledged(
    agentId: string,
  ): Pick<EventPayload<'bridge.message_dropped'>, 'runtime' | 'target'>;
  attachments: BridgeAttachments;
  /** The model that writes down voice notes for this agent, when one is set up. */
  transcriptionModel(agentId: string): string | undefined;
  budgetAllows(agentId: string): boolean;
  replyFiles(runId: string, messageId: string): readonly ReplyFile[];
  api(accountId: string): VendorApi;
  sockets: Pick<SocketTransport, 'open'>;
  /** A public address and a verified webhook: what WhatsApp needs to reach this computer. */
  webhook(accountId: string): 'verified' | 'waiting' | 'none';
  checkAccount(accountId: string): void;
  locale(): 'en' | 'pt-BR';
  randomBytes(size: number): Uint8Array;
  random(): number;
  /** Calls back after a change of an account, its agent or its webhook. */
  onAccounts(changed: () => void): () => void;
}

export interface Drop {
  accountId: string;
  chatId: string;
  reason: BridgeDropReason;
  agentId: string | null;
}
