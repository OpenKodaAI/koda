import * as z from 'zod';
import { ApprovalDetailSchema } from '@koda/contracts/entities/approval';
import { parseCommandLine, peeled } from '../../guardrails';
import type { ApprovalSnapshot } from '../../inbox';
import { startSubject } from './m9-session-runs';

/** What an approval asks, in the words of the person (L25 §5.2.2): a command, a file, a site. */

export interface AskedRow {
  kind: string;
  tool_name: string | null;
  target: string | null;
  subject_ref: string | null;
  /** `approvals.classes` and `approvals.details`, redacted when they were stored. */
  classes: string;
  details: string;
}
type Words = Pick<ApprovalSnapshot, 'about' | 'title' | 'place'>;

const Classes = z.array(z.string());
const Details = z.array(ApprovalDetailSchema);

/** A title is one line, and the card has the rest. */
const TITLE_MAX = 120;
const DETAIL = 'guardrails.detail.';

const TEAM_ABOUT = {
  agent_create: 'agents',
  channel_create: 'channel',
  channel_invite: 'invite',
} as const;
const FILE_ABOUT = { write: 'change', delete: 'delete', read: 'read' } as const;
const CLASS_ABOUT = { ...FILE_ABOUT, execute: 'run', network: 'open', send: 'send' } as const;

/**
 * What a CLI calls its own kinds of calls. They name nothing that a person knows, and the class of
 * the call says what they do.
 */
const KINDS_OF_CALLS = new Set(
  [
    ...['commandExecution', 'fileChange', 'mcpToolCall', 'dynamicToolCall', 'webSearch'],
    ...['runtime.tool', 'mcp', 'tool', 'shell', 'bash', 'execute', 'edit', 'move', 'write'],
    ...[
      'multiedit',
      'notebookedit',
      'webfetch',
      'fetch',
      'url',
      'read',
      'search',
      'think',
      'other',
    ],
  ].map((name) => name.toLowerCase()),
);

function oneLine(text: string): string {
  const [first = '', ...more] = text.trim().split('\n');
  const line = first.trim();
  return line.length > TITLE_MAX || more.length > 0
    ? `${line.slice(0, TITLE_MAX - 1).trimEnd()}…`
    : line;
}

/** Codex writes `/bin/zsh -lc 'pnpm test'` for each command: the title names what the shell gets. */
function inShell(command: string): string {
  const inner =
    peeled(parseCommandLine(command, 'posix')) ?? peeled(parseCommandLine(command, 'win32'));
  return inner?.raw ?? command;
}

const parts = (path: string) => path.split(/[\\/]/).filter(Boolean);
const isPath = (text: string) => /^(\/|[A-Za-z]:[\\/]|\\\\)/.test(text);

/** The end of a path says where it is; the start is the same for all of them. */
export function shortPath(path: string): string {
  const all = parts(path);
  if (all.length <= 3) return path;
  const separator = path.includes('\\') && !path.includes('/') ? '\\' : '/';
  return `…${separator}${all.slice(-2).join(separator)}`;
}

/** The own tool of a CLI has the kind of the CLI in front, and a hash where its name is no word. */
const OWN_TOOL = /^cli:[a-z-]+:(?:[\da-f]{40}$)?/;

/**
 * `mcp__linear__create_issue` reads "linear · create issue", as in the conversation (L08 §9.2), and
 * a kind of call reads nothing.
 */
export function toolWords(tool: string): string {
  const name = tool.replace(OWN_TOOL, '');
  if (KINDS_OF_CALLS.has(name.toLowerCase())) return '';
  const spaced = (text: string) =>
    text
      .replace(/([a-z\d])([A-Z])/g, '$1 $2')
      .replace(/[_\-.]+/g, ' ')
      .trim()
      .toLowerCase();
  const [, server, call] = /^mcp__(.+?)__(.+)$/.exec(name) ?? [];
  return oneLine(server && call ? `${spaced(server)} · ${spaced(call)}` : spaced(name));
}

function hostOf(url: string): string {
  return URL.canParse(url) ? new URL(url).host : oneLine(url);
}

function aboutTool(row: AskedRow): Words {
  const details = Details.parse(JSON.parse(row.details));
  const classes = Classes.parse(JSON.parse(row.classes));
  const detail = (name: string) =>
    details.find(({ labelKey }) => labelKey === DETAIL + name)?.value ?? '';
  const command = detail('command');
  if (command) {
    const folder = detail('folder');
    return {
      about: 'run',
      title: oneLine(inShell(command)),
      ...(folder ? { place: shortPath(folder) } : {}),
    };
  }
  const url = detail('url');
  if (url) return { about: 'open', title: hostOf(url) };
  const recipient = detail('recipient');
  if (recipient) return { about: 'send', title: oneLine(recipient) };
  const only = classes.length === 1 ? classes[0] : undefined;
  const files = details.filter((d) => d.labelKey === `${DETAIL}target` && isPath(d.value));
  const file = files[0]?.value;
  if (file !== undefined && only !== undefined && only in FILE_ABOUT)
    return {
      about: FILE_ABOUT[only as keyof typeof FILE_ABOUT],
      title: files.length > 1 ? '' : (parts(file).at(-1) ?? file),
      place: shortPath(file.slice(0, -(parts(file).at(-1) ?? '').length - 1) || '/'),
    };
  const title = toolWords(row.tool_name ?? '');
  if (title === '' && only !== undefined && only in CLASS_ABOUT)
    return { about: CLASS_ABOUT[only as keyof typeof CLASS_ABOUT], title: '' };
  return { title };
}

/** The name of a tool says nothing to a person: the command, the file or the site does. */
export function askedOf(row: AskedRow): Words {
  const { tool_name: tool, target } = row;
  if (tool === 'browser_fill_secret' && target) return { about: 'fill', title: target };
  if (tool === 'computer' && row.subject_ref?.startsWith(startSubject('')))
    return { about: 'screen', title: '' };
  const team = TEAM_ABOUT[tool as keyof typeof TEAM_ABOUT];
  if (team) return { about: team, title: '' };
  switch (row.kind) {
    case 'tool':
      return aboutTool(row);
    case 'egress':
      return { title: target ?? hostRow(row) };
    case 'instructions.write':
      return { title: target && isPath(target) ? (parts(target).at(-1) ?? '') : '' };
    case 'skill.write':
      return { title: named(row, 'approval.skill.name') };
    default:
      return { title: '' };
  }
}

function named(row: AskedRow, labelKey: string): string {
  const found = Details.parse(JSON.parse(row.details)).find((d) => d.labelKey === labelKey);
  return found ? oneLine(found.value) : '';
}
const hostRow = (row: AskedRow) => named(row, `${DETAIL}host`);
