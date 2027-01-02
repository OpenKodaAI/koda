import type { ReactNode } from 'react';
import type { MessageBlock, MessageBlockType } from '@/domain';

/** Where a block is rendered: lets cards link back to their conversation and agent. */
export interface BlockContext {
  conversationId: string;
  sessionId?: string;
  /** A durable owner for local preview images when this block belongs to a transcript. */
  messageId?: string;
  agentId?: string;
  /** Runs this message again; only for the last answer of a chat where nothing works. */
  retry?: () => Promise<boolean>;
  /** What frees the context of a conversation that is too long for its model (L07 §6). */
  freeContext?: ReactNode;
  /**
   * Puts words in the composer, where the person reads, changes and sends them. Absent in a
   * conversation that is only read: then the card of a service has nothing but links.
   */
  compose?: (text: string) => void;
  /** Present in a conversation: decisions and forms answer through the Core. */
  answers?: BlockAnswers;
}

/**
 * How decision and form blocks reach the Core (L06 §5.11.1): each answers through the one command
 * its id names. They resolve `true` once the Core accepted the answer; the block then arrives
 * resolved in the transcript. Absent, the blocks answer on their own (gallery, previews).
 */
export interface BlockAnswers {
  decide: (blockId: string, optionId: string, clickAt?: number) => Promise<boolean>;
  /** `values` leave through this call only: nothing keeps them (Secure Forms, L03 §5.4). */
  submit: (
    blockId: string,
    values: Record<string, string | number | boolean | string[]>,
  ) => Promise<boolean>;
  /** Ends a request without an answer. Undefined for one that only an answer or a stop ends. */
  cancelOf?: (blockId: string) => (() => Promise<boolean>) | undefined;
  /** False for a request the Core cannot take an answer for yet. */
  canAnswer: (blockId: string) => boolean;
  /** True when the answer may wait for the undo window; false for a Secure Form (no undo). */
  undoable: (blockId: string) => boolean;
  /** When the request expires: its undo window never outlives it (L06 §5.11.1). */
  expiresAt?: (blockId: string) => string | null | undefined;
}

export type BlockOf<T extends MessageBlockType> = Extract<MessageBlock, { type: T }>;

export type DecisionBlockData = BlockOf<'decision'>;
export type FormBlockData = BlockOf<'form'>;
