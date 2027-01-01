import type { CreationForm } from '@koda/contracts/entities/agent';
import type { PermissionMode } from '@koda/contracts/entities/common';

/** What this module needs (L19 §3.5). Compose wires it. */

/** The run behind a tool call. */
export interface TeamRun {
  rootRunId: string;
  agentId: string;
  mode: PermissionMode;
  /** A person asked for it and is there: no automation, no routine and no words from outside. */
  attended: boolean;
  /** What it thinks with. A new agent starts with the same. */
  brain: Pick<CreationForm, 'providerId' | 'modelId' | 'effort'>;
}

export interface TeamAgent {
  id: string;
  name: string;
  role: string;
  description: string;
  paused: boolean;
  /** The colour of its face, so that a new one stands out. */
  hue: string;
}

export interface TeamChannel {
  id: string;
  title: string;
  leadAgentId: string | null;
  agentIds: readonly string[];
}

export interface TeamDeps {
  runs: {
    facts(runId: string): TeamRun | undefined;
    /** Team writes that this run and its workers made or are making, before the given call. */
    writes(rootRunId: string, stepId: string): number;
  };
  agents: {
    /** Every agent that is not archived, in the order of the team. */
    list(): TeamAgent[];
    /** Refuses a form that `agents.create` would refuse, before the first agent exists. */
    check(form: CreationForm): Promise<void>;
    /** With the default permissions, and never with a wider mode than `modeCap`. */
    create(form: CreationForm, by: string, modeCap: PermissionMode): Promise<string>;
  };
  channels: {
    /** The channels that the agent is a member of. */
    of(agentId: string): TeamChannel[];
    create(
      input: { title: string; agentIds: readonly string[]; leadAgentId: string },
      by: string,
    ): string;
    invite(input: { conversationId: string; agentIds: readonly string[] }, by: string): void;
  };
}
