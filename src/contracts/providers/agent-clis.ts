import type { ProviderBrandName } from './brands';

interface AgentCli {
  /** The provider whose plan the program signs in to. One program for each provider. */
  brand: ProviderBrandName;
  /** What the program speaks (L05 §5.6). */
  runtime: 'claude-cli' | 'codex' | 'copilot' | 'acp';
  /** The switch of L05 §5.10. It stands for the accepted disclosure. */
  flag: `runtimes.${string}`;
}

/**
 * The vendor programs that Koda knows by name, the most used first (L05 §5.3, ADR 0215). Zod-free:
 * the Core, the renderer and the mock Core read this one table. How each is found, started and
 * signed in to is in `resources/runtimes.json`, by the same key.
 */
export const AGENT_CLIS = {
  'claude-cli': { brand: 'anthropic', runtime: 'claude-cli', flag: 'runtimes.claudeCli' },
  codex: { brand: 'openai', runtime: 'codex', flag: 'runtimes.codex' },
  copilot: { brand: 'copilot', runtime: 'copilot', flag: 'runtimes.copilot' },
  antigravity: { brand: 'google', runtime: 'acp', flag: 'runtimes.antigravity' },
  grok: { brand: 'xai', runtime: 'acp', flag: 'runtimes.grokBuild' },
  vibe: { brand: 'mistral', runtime: 'acp', flag: 'runtimes.mistralVibe' },
  kimi: { brand: 'kimi', runtime: 'acp', flag: 'runtimes.kimiCode' },
  qwen: { brand: 'qwen', runtime: 'acp', flag: 'runtimes.qwenCode' },
  minimax: { brand: 'minimax', runtime: 'acp', flag: 'runtimes.minimaxCode' },
  opencode: { brand: 'opencode', runtime: 'acp', flag: 'runtimes.openCode' },
} as const satisfies Record<string, AgentCli>;

export type AgentCliKind = keyof typeof AGENT_CLIS;
export const AGENT_CLI_KINDS = Object.keys(AGENT_CLIS) as readonly AgentCliKind[];

/** An agent that the person added with its own command (`acp:<id>`). All of them have one switch. */
const OWN_AGENT = { brand: 'acp', runtime: 'acp', flag: 'runtimes.acpGeneric' } as const;

export function isAgentCli(kind: string): kind is AgentCliKind {
  return Object.hasOwn(AGENT_CLIS, kind);
}
export function agentCli(kind: string) {
  return isAgentCli(kind) ? AGENT_CLIS[kind] : OWN_AGENT;
}
/** The vendor's own program for a provider, or nothing when there is none that Koda may drive. */
export function agentCliOf(brand: string): AgentCliKind | undefined {
  return AGENT_CLI_KINDS.find((kind) => AGENT_CLIS[kind].brand === brand);
}
