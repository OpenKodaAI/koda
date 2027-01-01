import { emptyDraft, isValidUrl, type McpDraft } from './mcp';

/** What other programs write for one server: `mcpServers` of Claude, Cursor and VS Code. */
interface Entry {
  command?: string;
  args: string[];
  env: string[];
  url?: string;
  headers: string[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Only the names of variables and headers are read: their values are secrets. */
function toEntry(value: unknown): Entry | undefined {
  if (!isRecord(value)) return undefined;
  const { command, url, args, env, headers } = value;
  if (typeof command !== 'string' && typeof url !== 'string') return undefined;
  return {
    ...(typeof command === 'string' && { command }),
    ...(typeof url === 'string' && { url }),
    args: Array.isArray(args)
      ? args.filter((word): word is string => typeof word === 'string')
      : [],
    env: isRecord(env) ? Object.keys(env) : [],
    headers: isRecord(headers) ? Object.keys(headers) : [],
  };
}

/** Flags of `docker run` that take the next word as their value. */
const DOCKER_VALUES = /^(-e|--env|-v|--volume|--mount|--name|--network|--net|-p|--publish|-w|-u)$/;

/** A valid name for a server out of a package, an image or a host: `server-github` is `github`. */
function nameFrom(text: string): string {
  const last = text.split('/').at(-1) ?? '';
  const plain = last
    .toLowerCase()
    .replace(/\.(exe|cmd|js|mjs|py)$/, '')
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^(mcp-server-|server-|mcp-)/, '')
    .replace(/(-mcp-server|-mcp|-server)$/, '')
    .replace(/^[^a-z0-9]+|-+$/g, '');
  return plain.slice(0, 40);
}

function nameFromHost(url: string): string {
  const parts = new URL(url).hostname.split('.').filter((part) => !/^(www|mcp|api)$/.test(part));
  return nameFrom(parts.length > 1 ? (parts.at(-2) ?? '') : (parts[0] ?? ''));
}

/** Words of a command line, with what is between quotes kept together. */
function words(line: string): string[] {
  return [...line.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map(
    ([, double, single, plain]) => double ?? single ?? plain ?? '',
  );
}

const argRows = (args: string[]) => args.map((text, id) => ({ id, text, secret: false }));
const secretRows = (keys: string[]) => keys.map((key, id) => ({ id, key, set: false }));

/** `name@1.2`, `@scope/name@1.2` or `name==1.2` into the name and its version. */
function pinned(spec: string): { name: string; version: string } {
  const at = spec.includes('==') ? spec.indexOf('==') : spec.indexOf('@', 1);
  if (at < 1) return { name: spec, version: '' };
  const version = spec.slice(at).replace(/^(==|@)/, '');
  return { name: spec.slice(0, at), version: version === 'latest' ? '' : version };
}

function fromDocker(rest: string[]): Partial<McpDraft> | undefined {
  const env: string[] = [];
  let at = 0;
  for (let word = rest[at]; word?.startsWith('-'); word = rest[at]) {
    const value = DOCKER_VALUES.test(word) ? rest[at + 1] : undefined;
    if (/^(-e|--env)$/.test(word) && value) env.push(value.split('=')[0] ?? value);
    at += value === undefined ? 1 : 2;
  }
  const image = rest[at];
  if (!image) return undefined;
  const [full = image, digest = ''] = image.split('@');
  const tag = full.lastIndexOf(':') > full.lastIndexOf('/') ? full.lastIndexOf(':') : -1;
  const command = tag < 0 ? full : full.slice(0, tag);
  return {
    kind: 'oci',
    command,
    digest,
    version: tag < 0 ? '' : full.slice(tag + 1),
    name: nameFrom(command),
    args: argRows(rest.slice(at + 1)),
    ...(env.length > 0 && { env: secretRows(env) }),
  };
}

/** `npx`, `uvx` and `docker run` are packages that Koda can pin and check; the rest is a program. */
function fromCommand([command = '', ...args]: string[]): Partial<McpDraft> | undefined {
  if (!command || command.startsWith('-')) return undefined;
  const program = command
    .split(/[\\/]/)
    .at(-1)
    ?.replace(/\.(cmd|exe)$/, '');
  if (program === 'npx' || program === 'uvx') {
    const rest = args.filter((word, at) => at > 0 || !/^(-y|--yes)$/.test(word));
    const [spec, ...own] = rest;
    if (spec && !spec.startsWith('-')) {
      const { name, version } = pinned(spec);
      const kind = program === 'npx' ? 'npm' : 'pypi';
      return { kind, command: name, version, name: nameFrom(name), args: argRows(own) };
    }
  }
  if (program === 'docker' && args[0] === 'run') return fromDocker(args.slice(1));
  return { kind: 'binary', command, name: nameFrom(command), args: argRows(args) };
}

function fromEntry(name: string, entry: Entry): Partial<McpDraft> | undefined {
  if (entry.url) {
    if (!isValidUrl(entry.url)) return undefined;
    return {
      transport: 'http',
      url: entry.url,
      name: nameFrom(name) || nameFromHost(entry.url),
      ...(entry.headers.length > 0 && {
        authKind: 'headers' as const,
        headers: secretRows(entry.headers),
      }),
    };
  }
  const read = entry.command ? fromCommand([entry.command, ...entry.args]) : undefined;
  if (!read) return undefined;
  return {
    ...read,
    name: nameFrom(name) || read.name,
    env: entry.env.length > 0 ? secretRows(entry.env) : (read.env ?? []),
  };
}

function fromJson(text: string): Partial<McpDraft> | undefined {
  let value: unknown;
  try {
    // People also copy the inside of `mcpServers`: `"github": { … }`.
    value = JSON.parse(text.startsWith('{') ? text : `{${text.replace(/,\s*$/, '')}}`);
  } catch {
    return undefined;
  }
  const single = toEntry(value);
  if (single) return fromEntry('', single);
  if (!isRecord(value)) return undefined;
  const servers = [value.mcpServers, value.servers, value].find(isRecord) ?? {};
  const [first] = Object.entries(servers);
  const entry = first && toEntry(first[1]);
  return entry && fromEntry(first[0], entry);
}

/**
 * A server out of whatever its page says to copy: a link, a command line or the JSON of another
 * app. Values of variables and headers stay out: they are secrets and go through their own fields.
 */
export function readServer(text: string): McpDraft | undefined {
  const typed = text.trim();
  if (!typed) return undefined;
  const read = /^[{"]/.test(typed)
    ? fromJson(typed)
    : isValidUrl(typed)
      ? { transport: 'http' as const, url: typed, name: nameFromHost(typed) }
      : fromCommand(words(typed));
  return read && { ...emptyDraft(), env: [], ...read };
}
