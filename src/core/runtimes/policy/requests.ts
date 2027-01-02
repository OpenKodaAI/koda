import { createHash } from 'node:crypto';
import * as z from 'zod';
import type { RuntimeToolView } from '@koda/contracts/entities/runtime';
import type { ToolClass } from '@koda/contracts/entities/tool';
import { resolvePath, type DecisionFacts } from '../../guardrails';
import { KodaError } from '../../kernel';
import type { ExternalKind, ExternalStart } from '../ports';

export function kindOf(start: ExternalStart): ExternalKind {
  switch (start.installation) {
    case 'claude-cli':
    case 'copilot':
    case 'codex':
      return start.installation;
    default:
      return 'acp';
  }
}
/**
 * Tools of Claude Code that touch only its own session: the list of its tasks, its background tasks,
 * the search for its tools and the start of a subagent, whose calls come here one by one (R5848).
 */
const OWN = Object.fromEntries(
  [
    'TodoWrite',
    'TaskCreate',
    'TaskGet',
    'TaskList',
    'TaskUpdate',
    'TaskOutput',
    'TaskStop',
    'ToolSearch',
    'Agent',
    'Task',
  ].map((tool) => [tool, null]),
);
const mapping: Record<ExternalKind, Readonly<Record<string, ToolClass | null>>> = {
  'claude-cli': {
    Read: 'read',
    Glob: 'read',
    Grep: 'read',
    LS: 'read',
    Write: 'write',
    Edit: 'write',
    MultiEdit: 'write',
    NotebookEdit: 'write',
    Bash: 'execute',
    WebFetch: 'network',
    WebSearch: 'network',
    ...OWN,
    // Its questions go to the person (`policy/bridge.ts`).
    AskUserQuestion: null,
  },
  codex: { commandExecution: 'execute', fileChange: 'write', networkAccess: 'network' },
  copilot: { shell: 'execute', write: 'write', read: 'read', url: 'network' },
  acp: {
    read: 'read',
    search: 'read',
    edit: 'write',
    move: 'write',
    delete: 'delete',
    execute: 'execute',
    fetch: 'network',
    think: null,
  },
};
/** What a call may do when Koda cannot tell. */
export const UNKNOWN: readonly ToolClass[] = ['execute', 'write', 'network'];
export const knownTool = (kind: ExternalKind, tool: string) => Object.hasOwn(mapping[kind], tool);
const args = z.record(z.string(), z.unknown());
const text = z.string().min(1).max(4096);
export const requestSchema = z.object({
  pid: z.int().positive(),
  callId: z.string().min(1).max(128),
  tool: z.string().min(1).max(128),
  input: args,
});
export type RequestInput = Omit<z.input<typeof requestSchema>, 'input'> & { input: unknown };
const Mcp = {
  codex: z.object({ server: text, tool: text }).transform((m) => [m.server, m.tool] as const),
  copilot: z
    .object({ serverName: text, toolName: text })
    .transform((m) => [m.serverName, m.toolName] as const),
};
/** The server and the tool, for a runtime that puts both in the input of one tool. */
function mcpTool(kind: ExternalKind, tool: string, input: unknown) {
  if (kind === 'codex' && tool === 'mcpToolCall') return Mcp.codex.safeParse(input).data;
  if (kind === 'copilot' && tool === 'mcp') return Mcp.copilot.safeParse(input).data;
  return undefined;
}
export function bridged(kind: ExternalKind, tool: string, input: unknown) {
  if (kind === 'claude-cli' && tool.startsWith('mcp__koda__'))
    return tool.slice('mcp__koda__'.length);
  const call = mcpTool(kind, tool, input);
  return call?.[0] === 'koda' ? call[1] : undefined;
}
/**
 * The name that rules and approvals of the person use. A tool that Koda does not know keeps the
 * name of its CLI in front, so it never takes the grant of a native tool with the same name.
 */
export function ruleName(kind: ExternalKind, tool: string, input: unknown, readable = true) {
  if (readable && knownTool(kind, tool)) return tool;
  const call = mcpTool(kind, tool, input);
  const name = call ? `mcp__${call[0]}__${call[1]}` : tool;
  const safe = /^[\w.-]{1,100}$/.test(name);
  return `cli:${kind}:${safe ? name : createHash('sha256').update(name).digest('hex').slice(0, 40)}`;
}
export function riskClasses(
  kind: ExternalKind,
  tool: string,
  input: unknown,
  lookup?: (name: string) => readonly ToolClass[] | undefined,
): ToolClass[] {
  const name = bridged(kind, tool, input);
  const resolved = name && lookup?.(name);
  if (resolved) return [...resolved];
  const column = mapping[kind];
  if (!knownTool(kind, tool)) return [...UNKNOWN];
  const cls = column[tool];
  return cls ? [cls] : [];
}
const file = z.object({ path: text });
const edits = z.array(z.object({ before: file.optional(), after: file.optional() })).max(128);
/**
 * ACP names a file in `locations`. The input of the tool belongs to the agent, which may call it
 * `path`, `file_path`, `filePath` or `Path`. Every file that is named anywhere is judged (R5912).
 */
const located = z.array(z.object({ path: text }).loose()).max(128);
const PATH_NAMES = ['path', 'file_path', 'filePath', 'Path'];
function acpPaths(a: Record<string, unknown>, locations: unknown) {
  const named = PATH_NAMES.filter((name) => a[name] !== undefined).map((name) =>
    text.parse(a[name]),
  );
  const paths = [...named, ...located.parse(locations ?? []).map((place) => place.path)];
  return z.array(text).min(1).parse(paths);
}
function pathInputs(
  kind: ExternalKind,
  tool: string,
  a: Record<string, unknown>,
  locations?: unknown,
) {
  if (kind === 'claude-cli' && ['Glob', 'Grep', 'LS'].includes(tool))
    return [text.parse(a.path ?? '.')];
  if (kind === 'claude-cli')
    return [text.parse(tool === 'NotebookEdit' ? a.notebook_path : a.file_path)];
  if (kind === 'copilot' && tool === 'write') {
    const targets = edits
      .parse(a.fileEdits ?? [])
      .flatMap((x) => [x.before?.path, x.after?.path])
      .filter((p): p is string => !!p);
    return [text.parse(a.fileName), ...targets];
  }
  if (kind === 'codex') return a.path ? [text.parse(a.path)] : [];
  if (kind === 'acp' && tool === 'move') return [text.parse(a.from), text.parse(a.to)];
  if (kind === 'acp') return acpPaths(a, locations);
  return [text.parse(a.path)];
}

async function target(start: ExternalStart, value: string) {
  const { workspace, cwd } = start;
  const flavour = workspace.platform === 'win32' ? 'win32' : 'posix';
  const absolute = resolvePath(value, { flavour, cwd, realpath: (p) => p });
  return workspace.realpath(absolute);
}
function assertSandbox(a: Record<string, unknown>) {
  if (
    a.requestSandboxBypass ||
    a.requestSandboxPermissive ||
    a.sandboxPathGrant ||
    a.managedApprovalRequired
  )
    throw new KodaError('runtime.blocked_by_policy');
}
async function commandFacts(start: ExternalStart, kind: ExternalKind, a: Record<string, unknown>) {
  const line = z
    .string()
    .min(1)
    .max(1_048_576)
    .parse(kind === 'copilot' ? a.fullCommandText : (a.command ?? a.CommandLine));
  const cwd = await target(start, text.parse(a.resolvedWorkingDirectory ?? a.cwd ?? start.cwd));
  return { shell: { line, cwd, env: Object.keys(args.parse(a.env ?? {})) } };
}
export async function requestFacts(
  start: ExternalStart,
  tool: string,
  input: Record<string, unknown>,
  classes: ToolClass[],
): Promise<DecisionFacts> {
  const kind = kindOf(start);
  const a = kind === 'acp' ? args.parse(input.rawInput ?? input) : input;
  assertSandbox(a);
  if (classes.length !== 1 || !knownTool(kind, tool)) return {};
  const access = classes[0];
  if (access === 'read' || access === 'write' || access === 'delete') {
    const targets = new Set(pathInputs(kind, tool, a, input.locations));
    const paths = await Promise.all(
      [...targets].map(async (p) => ({ path: await target(start, p), access })),
    );
    return { paths, fileTool: true };
  }
  if (access === 'execute') return commandFacts(start, kind, a);
  if (access === 'network' && tool !== 'WebSearch') return { urls: [z.url().parse(a.url)] };
  return {};
}

const ROWS: Partial<Record<ToolClass, RuntimeToolView['kind']>> = {
  execute: 'run',
  write: 'edit',
  read: 'read',
  delete: 'delete',
  network: 'web',
};
/** How the row of a call that Koda decided about reads in the conversation. */
export function rowView(
  name: string,
  classes: readonly ToolClass[],
  facts: DecisionFacts,
  input: Record<string, unknown>,
): RuntimeToolView {
  const [only] = classes;
  const kind = (classes.length === 1 && only && ROWS[only]) || 'tool';
  const asked = typeof input.query === 'string' ? input.query : undefined;
  const target = facts.shell?.line ?? facts.paths?.[0]?.path ?? facts.urls?.[0] ?? asked ?? null;
  return { kind, name: name.slice(0, 128), target: target?.slice(0, 512) ?? null };
}
