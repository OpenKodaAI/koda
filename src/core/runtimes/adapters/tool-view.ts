import * as z from 'zod';
import type { RuntimeToolView } from '@koda/contracts/entities/runtime';
import { createHash } from 'node:crypto';
import type { ExternalKind } from '../ports';
import { record } from './usage';

type Kind = RuntimeToolView['kind'];
type Input = Record<string, unknown>;

const SEARCH = 'web_search';
export const mcpName = (server: unknown, tool: unknown) =>
  `mcp__${String(server)}__${String(tool)}`;

/** The CLI's id of a call. A few agents make very long ones, which are shortened the same way. */
export function callIdOf(raw: unknown) {
  const id = z.string().min(1).parse(raw);
  return id.length <= 128 ? id : createHash('sha256').update(id).digest('hex');
}

const first = (input: Input, keys: readonly string[]) => {
  for (const key of keys) {
    const value = input[key];
    if (typeof value === 'string' && value.trim()) return value;
  }
  return null;
};
const PATH = ['file_path', 'notebook_path', 'path', 'fileName', 'filePath'];
function view(kind: Kind, name: unknown, target: string | null = null): RuntimeToolView {
  const text = typeof name === 'string' && name.trim() ? name.trim() : 'tool';
  return { kind, name: text.slice(0, 128), target: target?.slice(0, 512) ?? null };
}

/** The tools of Claude Code and Copilot that have a row of their own (L08 §9.1). */
const NAMED: Readonly<Record<string, readonly [Kind, readonly string[]]>> = {
  Bash: ['run', ['command']],
  bash: ['run', ['command']],
  powershell: ['run', ['command']],
  Read: ['read', PATH],
  LS: ['read', PATH],
  view: ['read', PATH],
  Write: ['create', PATH],
  create: ['create', PATH],
  Edit: ['edit', PATH],
  MultiEdit: ['edit', PATH],
  NotebookEdit: ['edit', PATH],
  edit: ['edit', PATH],
  str_replace_editor: ['edit', PATH],
  Glob: ['search', ['pattern']],
  Grep: ['search', ['pattern']],
  glob: ['search', ['pattern']],
  grep: ['search', ['pattern']],
  rg: ['search', ['pattern']],
  WebFetch: ['web', ['url']],
  web_fetch: ['web', ['url']],
};
function named(name: unknown, input: Input) {
  if (name === 'WebSearch' || name === SEARCH) return view('web', SEARCH, first(input, ['query']));
  const known = typeof name === 'string' && Object.hasOwn(NAMED, name) ? NAMED[name] : undefined;
  return known
    ? view(known[0], name, first(input, known[1]))
    : view('tool', name, first(input, ['description']));
}

function codex(item: Input) {
  switch (item.type) {
    case 'commandExecution':
      return view('run', 'command', first(item, ['command']));
    case 'fileChange': {
      const change = z.array(record).safeParse(item.changes).data?.[0];
      return view('edit', 'file_change', change ? first(change, ['path']) : null);
    }
    case 'mcpToolCall':
      return view('tool', mcpName(item.server, item.tool));
    case 'webSearch':
      return view('web', SEARCH, first(item, ['query']));
    default:
      return view('tool', item.tool);
  }
}

const ACP: Readonly<Record<string, Kind>> = {
  read: 'read',
  edit: 'edit',
  move: 'edit',
  delete: 'delete',
  search: 'search',
  execute: 'run',
  fetch: 'web',
};
function acp(call: Input) {
  const input = record.safeParse(call.rawInput).data ?? {};
  const kind = ACP[String(call.kind)] ?? 'tool';
  const place = z.array(record).safeParse(call.locations).data?.[0];
  const target =
    (place && first(place, ['path'])) ??
    first(input, ['command', 'CommandLine', ...PATH, 'Path', 'url', 'query']);
  const title = first(call, ['title']);
  // The title of an agent is a sentence of its own. It names the tool only when nothing else does.
  return kind === 'tool'
    ? view(kind, title ?? call.kind, target)
    : view(kind, String(call.kind), target ?? title);
}

export function toolView(kind: ExternalKind, frame: Input): RuntimeToolView {
  const input = (raw: unknown) => record.safeParse(raw).data ?? {};
  switch (kind) {
    case 'claude-cli':
      return named(frame.name, input(frame.input));
    case 'copilot':
      return frame.mcpServerName
        ? view('tool', mcpName(frame.mcpServerName, frame.mcpToolName ?? frame.toolName))
        : named(frame.toolName, input(frame.arguments));
    case 'codex':
      return codex(frame);
    case 'acp':
      return acp(frame);
  }
}

const Parts = z.array(z.object({ text: z.string() }).catch({ text: '' }));
/** The text in a list of content parts, or the text itself. */
export function spoken(raw: unknown): string | undefined {
  const text = typeof raw === 'string' ? raw : Parts.safeParse(raw).data?.map((p) => p.text);
  const said = (Array.isArray(text) ? text.filter(Boolean).join('\n') : text)?.trim();
  return said ? said.slice(0, 4000) : undefined;
}

/** What a Codex item that failed says for itself. The end of a long output has the error. */
export function codexFailure(item: Input) {
  const error = record.safeParse(item.error).data;
  const output = typeof item.aggregatedOutput === 'string' ? item.aggregatedOutput : undefined;
  return (
    spoken(error?.message) ??
    spoken(record.safeParse(item.result).data?.content) ??
    spoken(item.contentItems) ??
    spoken(output?.slice(-4000))
  );
}
