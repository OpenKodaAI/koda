/**
 * What the Core calls a process that is not known by its executable (L22 §7, R4677): the type that
 * Electron gives it, or what Koda started it for. Each has its text at `memory.names.*`.
 */
const NAMES = {
  Browser: 'app',
  Tab: 'window',
  GPU: 'graphics',
  Utility: 'utility',
  Zygote: 'launcher',
  'Sandbox helper': 'sandbox',
  'Pepper Plugin': 'plugin',
  'Pepper Plugin Broker': 'plugin',
  Unknown: 'unknown',
  core: 'core',
  runtime: 'runtime',
  mcp: 'mcp',
  browser: 'browser',
  tool: 'tool',
  terminal: 'terminal',
  git: 'git',
  embedder: 'embedder',
  lsp: 'lsp',
} as const;

export type ProcessNameKey = (typeof NAMES)[keyof typeof NAMES];

/** Undefined for an executable, which is shown as it is. */
export function processNameKey(name: string): ProcessNameKey | undefined {
  return Object.hasOwn(NAMES, name) ? NAMES[name as keyof typeof NAMES] : undefined;
}
