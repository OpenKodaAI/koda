/** What fills an agent's context window, by kind. */
export type ContextCategoryId =
  | 'messages' // the conversation so far
  | 'files' // files and attachments read into the thread
  | 'tools' // built-in tool definitions
  | 'integrations' // tool definitions from integrations and MCP servers
  | 'instructions' // instructions shipped by integrations and MCP servers
  | 'skills' // skill descriptions
  | 'knowledge' // knowledge snippets retrieved for the thread
  | 'memory' // saved memories loaded at start
  | 'subagents' // sub-agent definitions the agent can delegate to
  | 'system'; // the agent's own instructions and Koda's system prompt

/** One contributor inside a category, e.g. a single integration or skill. */
export interface ContextItem {
  name: string;
  tokens: number;
  /** Integration key or MCP server id, for `BrandIcon`. */
  brand?: string;
}

export interface ContextCategory {
  id: ContextCategoryId;
  tokens: number;
  /** Heaviest contributors, when the category is made of several parts. */
  items?: ContextItem[];
  /** How many parts the category has in total (items may list only the heaviest). */
  count?: number;
}

/** Definitions that are available but only loaded on demand, so they do not count yet. */
export interface DeferredContext {
  id: Extract<ContextCategoryId, 'tools' | 'integrations' | 'skills'>;
  tokens: number;
  count: number;
}

/**
 * When older messages are summarised: `auto` keeps `bufferTokens` free for the summary,
 * a number is a share of the window (0–1), `off` never compacts.
 */
export type AutoCompactSetting = 'auto' | 'off' | number;

/** A snapshot of an agent's context window in one conversation. */
export interface ContextUsage {
  limitTokens: number;
  autoCompactAt: AutoCompactSetting;
  /** Space kept free for the compaction summary when `autoCompactAt` is `auto`. */
  bufferTokens: number;
  categories: ContextCategory[];
  deferred?: DeferredContext[];
}
