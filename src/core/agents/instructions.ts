import { AGENT_LIMITS } from '@koda/contracts/entities/agent';
import type { Principal } from '@koda/contracts/principal';
import type { WriteTx } from '../db';
import { emit, type AgentsContext } from './context';
import type { VersionRow } from './store';

/** Instruction versions (L10 §2 `agent_instruction_versions`): newest 50 kept, plus version 1. */

/** Newest versions kept besides version 1. */
const KEEP_NEWEST = AGENT_LIMITS.instructionVersionsMax - 1;

/**
 * Writes version `current + 1` with `text` when it differs from the current text, prunes, emits
 * `agent.instructions_changed`, and returns the version the agent now points at.
 */
export function writeInstructions(
  ctx: AgentsContext,
  tx: WriteTx,
  agent: { id: string; instructions_version: number },
  text: string,
  author: VersionRow['author'],
  principal: Principal,
): number {
  const current = ctx.store.version(agent.id, agent.instructions_version);
  if (current && current.text === text) return agent.instructions_version;
  const latest = ctx.store.versions(agent.id)[0]?.version ?? 0;
  const version = latest + 1;
  ctx.store.insertVersion(agent.id, version, text, author, ctx.clock.now());
  ctx.store.pruneVersions(agent.id, KEEP_NEWEST);
  emit(ctx, tx, 'agent.instructions_changed', principal, { agentId: agent.id, version, author });
  return version;
}

/** Version 1 of a new agent. */
export function firstInstructions(
  ctx: AgentsContext,
  agentId: string,
  text: string,
  author: VersionRow['author'],
): void {
  ctx.store.insertVersion(agentId, 1, text, author, ctx.clock.now());
}
