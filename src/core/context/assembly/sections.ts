import { runtimeRoot } from '../compaction/runtime';
import type { DeferredContext } from '@koda/contracts/entities/context';
import type {
  AgentPromptInfo,
  ContextRun,
  ContextToolDefinition,
  EnvironmentFacts,
} from '../ports';
import { fill, renderKodaPrompt } from '../prompts/koda-prompt';
import * as T from '../prompts/templates';
import { o200kCount, truncateToTokens } from '../tokens/tokenizer';
import type { FrozenDoc, FrozenSystem, FrozenTool } from './frozen';

/** The stable prefix is frozen once per run. Optional sections 7–9 come from the resource owners. */

export const PROJECT_INSTRUCTIONS_MAX_TOKENS = 8_000;

/** Sections 1 and 2: the sent definitions, built-in first, in the registry's order. */
export function toolSections(defs: readonly ContextToolDefinition[]): {
  tools: FrozenTool[];
  deferred: DeferredContext[];
} {
  const sent = defs.filter((d) => !d.deferred);
  const native = sent.filter((d) => d.origin === 'native' || d.origin === 'runtime');
  const inline = sent.filter((d) => d.origin === 'mcp' || d.origin === 'integration');
  const tools: FrozenTool[] = [
    ...native.map((d) => frozenTool(d, 'tools', d.group)),
    ...inline.map((d) => frozenTool(d, 'integrations', d.originRef ?? d.group)),
  ];
  const deferred: DeferredContext[] = [];
  const add = (id: DeferredContext['id'], list: readonly ContextToolDefinition[]) => {
    if (list.length === 0) return;
    const tokens = list.reduce((acc, d) => acc + o200kCount(toolText(d)), 0);
    deferred.push({ id, tokens, count: list.length });
  };
  const late = defs.filter((d) => d.deferred);
  add(
    'tools',
    late.filter((d) => d.origin === 'native' || d.origin === 'runtime'),
  );
  add(
    'integrations',
    late.filter((d) => d.origin === 'mcp' || d.origin === 'integration'),
  );
  return { tools, deferred };
}

// Keep the original built-ins and instruction snapshot. Search loads and external
// grants change between model calls, including a resume from a stored turn.
export function refreshTools(
  doc: FrozenDoc,
  definitions: readonly ContextToolDefinition[],
): FrozenDoc {
  const initial = new Map(doc.tools.filter((t) => t.category === 'tools').map((t) => [t.name, t]));
  const eligible = definitions.filter(
    (d) =>
      d.origin === 'mcp' ||
      d.origin === 'integration' ||
      d.onDemand ||
      d.deferred ||
      d.name === 'tool_search' ||
      initial.has(d.name),
  );
  const { tools, deferred } = toolSections(eligible);
  return {
    ...doc,
    tools: tools.map((t) => (t.category === 'tools' ? (initial.get(t.name) ?? t) : t)),
    deferred: [...deferred, ...doc.deferred.filter((d) => d.id === 'skills')],
  };
}

function frozenTool(
  d: ContextToolDefinition,
  category: FrozenTool['category'],
  item: string,
): FrozenTool {
  return {
    name: d.name,
    description: d.description,
    inputSchema: { ...d.inputSchema },
    category,
    item,
  };
}

/** The text a definition costs: what the provider serialises (name, description, schema). */
export function toolText(d: Pick<ContextToolDefinition, 'name' | 'description' | 'inputSchema'>) {
  return JSON.stringify({ name: d.name, description: d.description, input_schema: d.inputSchema });
}

export interface SystemSectionsInput {
  run: ContextRun;
  agent: AgentPromptInfo;
  env: EnvironmentFacts;
  /** Whether any file tool is among the sent definitions (Files section, L07 §5.2). */
  fileTools: boolean;
  skills?: boolean;
  knowledge?: boolean;
}

/** Sections 3–9 (L07 §5.1), with the external-instruction reductions of §5.1. */
export function systemSections(input: SystemSectionsInput): FrozenSystem[] {
  const { run, agent, env } = input;
  const external = run.instructionSource === 'external';
  const out: FrozenSystem[] = [];
  const outputDir = env.outputDir ?? agent.outputDir;
  out.push({
    section: 3,
    category: 'system',
    item: 'koda',
    text: renderKodaPrompt({
      agent: agent.name,
      role: agent.role,
      user: agent.userName,
      mode: run.permissionMode,
      agentLocale: agent.locale,
      memoryOrSkills: agent.memoryEnabled || !!input.skills,
      knowledge: !!input.knowledge,
      outputDir: input.fileTools ? runtimeRoot(outputDir, run) : null,
      coding: run.conversationKind === 'session',
      channel: run.conversationKind === 'channel',
      unattended: run.unattended,
    }),
  });
  out.push({
    section: 4,
    category: 'system',
    item: 'koda',
    text: fill(T.ENVIRONMENT, {
      os: env.os,
      shell: env.shell,
      hostAlias: env.hostAlias,
      cwd: external ? runtimeRoot(outputDir, run) : (env.workingDirectory ?? 'none'),
      branch: external ? 'none' : (env.branch ?? 'none'),
      mode: run.permissionMode,
    }),
  });
  if (agent.instructions.trim().length > 0) {
    out.push({
      section: 5,
      category: 'system',
      item: 'agent',
      text: fill(T.AGENT_INSTRUCTIONS, { instructions: agent.instructions }),
    });
  }
  // Section 6 is omitted for external-instruction runs (L07 §5.1, core3#4).
  const project = env.projectInstructions;
  if (!external && project !== null && project.text.trim() !== '') {
    const cut = truncateToTokens(project.text, PROJECT_INSTRUCTIONS_MAX_TOKENS);
    const body = cut.truncated ? `${cut.text}\n${T.PROJECT_TRUNCATED}` : cut.text;
    out.push({
      section: 6,
      category: 'system',
      item: 'project',
      text: fill(T.PROJECT_INSTRUCTIONS, { file: project.file, instructions: body }),
    });
  }
  return out;
}
