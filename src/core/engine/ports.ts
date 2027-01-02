export type {
  DeliveryDrop,
  DeliveryResult,
  BridgeUpdate,
  ExternalAuthority,
  ExternalDelivery,
  OpenResult,
} from './sessions/delivery-input';
export type * from './queue/ports';
import type * as z from 'zod';
import type {
  Conversation,
  ConversationDetail,
  ConversationKind,
  ConversationOrigin,
  PermissionMode,
} from '@koda/contracts/entities/conversation';
import type { EventPayload } from '@koda/contracts/events';
import type { Principal } from '@koda/contracts/principal';
import type {
  CreateInputSchema,
  ListInputSchema,
  MarkReadInputSchema,
  StatusInputSchema,
  UpdateAccessRow,
  UpdateInput,
} from '@koda/contracts/rpc/conversations';
import type { CommandResult, WriteTx } from '../db';

/**
 * Ports of the engine module (L06). M1 builds only `engine/conversations` (the 10 procedures of
 * L06 §3 that need no sessions or runs); sessions, runs and messages arrive in M3.
 */

// ---------------------------------------------------------------------------------------------
// Offered

/** What the internal `Conversations.create` port accepts beyond the RPC input (L06 §3.2). */
export interface CreateConversationInput {
  kind: ConversationKind;
  agentIds: readonly string[];
  leadAgentId?: string;
  title?: string;
  worktreeId?: string;
  /** Where its runs work (L24b §5.5); absent or null = this computer, or the host of the checkout. */
  hostId?: string | null | undefined;
  /** Internal callers only (L17–L20); the RPC always creates `user`. */
  origin?: ConversationOrigin;
  parentConversationId?: string;
  /** The task or automation the conversation belongs to (L17 §5.4, L18 §5.8). */
  taskId?: string;
  automationId?: string;
  hidden?: boolean;
  permissionMode?: PermissionMode;
}

/**
 * The internal port other modules use (L06 §3.2): L10 opens an agent's DM (`openDm`, also from
 * `onboarding.createTeam`), later milestones create channels, sessions and hidden conversations.
 * Every method takes an optional transaction so the caller can write the conversation together
 * with its own rows; without one it opens its own.
 */
export interface Conversations {
  /** The agent's DM, created when it has none (idempotent): `{ conversation, created }`. */
  openDm(
    agentId: string,
    tx?: WriteTx,
    principal?: Principal,
  ): { conversation: Conversation; created: boolean };
  /** L10 §5.4 step 6: tombstones every live DM of the agent; returns how many. */
  deleteDms(agentId: string, principal?: Principal): number;
  /** The DM that has the old name of the agent as its title gets the new one. */
  agentRenamed(agent: { id: string; from: string; to: string }, tx: WriteTx): void;
  /** Creates a conversation; a `dm` without a `taskId` is `openDm` (one DM per agent). */
  create(input: CreateConversationInput, tx?: WriteTx): Conversation;
  /** The conversation, or `undefined` when it does not exist or is deleted. */
  get(id: string): Conversation | undefined;
}

export type ListInput = z.output<typeof ListInputSchema>;
export type CreateInput = z.output<typeof CreateInputSchema>;
export type MarkReadInput = z.output<typeof MarkReadInputSchema>;
export type StatusInput = z.output<typeof StatusInputSchema>;

/** The `conversations.*` handlers' facade (L06 §3), backed by the same service as the port. */
export interface ConversationsService extends Conversations {
  list(
    input: ListInput,
    principal: Principal,
  ): { items: Conversation[]; nextCursor: string | null };
  detail(id: string): ConversationDetail;
  createFromRpc(input: CreateInput, principal: Principal): CommandResult<Conversation>;
  update(input: UpdateInput, principal: Principal, tx?: WriteTx): CommandResult<Conversation>;
  markRead(input: MarkReadInput, principal: Principal): CommandResult<{ unread: number }>;
  markUnread(id: string, principal: Principal): CommandResult<{ unread: number }>;
  finish(input: StatusInput, principal: Principal): CommandResult<Conversation>;
  archive(input: StatusInput, principal: Principal): CommandResult<Conversation>;
  reopen(input: StatusInput, principal: Principal): CommandResult<Conversation>;
  remove(id: string, principal: Principal): CommandResult<{ ok: true }>;
  /** The stored row `conversations.update`'s `accessFor` reads (L01 §3.2); undefined = none. */
  updateAccessRow(id: string): UpdateAccessRow | undefined;
  /** Hard-deletes tombstones older than the retention (L06 §5.9); returns how many. */
  purgeExpired(): number;
}

// ---------------------------------------------------------------------------------------------
// Consumed

/** What the engine reads about an agent (L10's `AgentDirectory`, narrowed). */
export interface DirectoryAgent {
  id: string;
  name: string;
  /** The agent's own permission mode (L09 §5.1), inherited by a conversation without override. */
  permissionMode: PermissionMode;
  /** The agent's model choice (L10 §2), inherited by a conversation without override. */
  providerId?: string | null;
  modelId?: string | null;
}

/** L10's agent directory; reads only (the engine never touches `agents`). */
export interface AgentDirectory {
  get(agentId: string): DirectoryAgent | undefined;
}

/**
 * The durable `jobs` queue of L02 (package P3), narrowed to what the purge needs. `enqueue` with
 * a `dedupKey` replaces nothing when a queued job has the same key. The M1 default is a no-op.
 */
export interface Jobs {
  register(kind: string, handler: (payload: Record<string, unknown>) => void): void;
  enqueue(
    tx: WriteTx,
    job: {
      kind: string;
      runAt: number;
      dedupKey?: string;
      payload?: Record<string, string | number | boolean | null>;
    },
  ): void;
}

/**
 * L04 model-policy's check behind `model.unavailable` (L06 §3, L04 §6): the model has a `models`
 * row with `available = 1` on a connected connection, and on `connectionId` when one is given.
 * Absent (before L04 is composed) = nothing can be checked and no model change is refused.
 */
export interface ModelCheck {
  isAvailable(modelId: string, connectionId: string | null): boolean;
  /** Whether a provider connection with that id exists (a connection-only change, no model). */
  hasConnection(connectionId: string): boolean;
}

/** Bus-only domain events the engine emits after commit (L06 §3.4, L18 §2.6). */
export interface EngineEvents {
  emit(name: 'conversation.updated', payload: EventPayload<'conversation.updated'>): void;
}

/** Ports of sessions and runs (package S, L06 §2–§6). */
export type * from './runs/ports';
export type * from './history-ports';
