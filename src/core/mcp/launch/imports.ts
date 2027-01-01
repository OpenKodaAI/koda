import * as z from 'zod';
import { resolve } from 'node:path';
import { read, locations } from './import-sources';
import { privateArg, privateUrl, sensitive } from './privacy';
import {
  McpDraftSchema,
  type McpImportCandidate,
  type McpScope,
  type McpServerDraft,
} from '@koda/contracts/entities/mcp';
import { KodaError } from '../../kernel';
import type { McpLauncher } from '../ports';
import type { McpLauncherDeps } from './ports';
import { prepareFields, endpointUrl, type ImportedValues } from './fields';
import { readServer } from './records';
import { configHash } from './identity';
import { normalizeLaunch, runsShell } from './review';

const strings = z.record(z.string(), z.string()).default({});
const input = z.object({
  command: z.string().optional(),
  url: z.string().optional(),
  cwd: z.string().optional(),
  args: z.array(z.string()).max(512).default([]),
  env: strings,
  headers: strings,
  http_headers: strings,
});
type Source = McpImportCandidate['source'];
type Staged = { view: McpImportCandidate; draft: McpServerDraft; values: ImportedValues };
type Create = (
  draft: McpServerDraft,
  values: ImportedValues,
  source: Source,
  signal: AbortSignal,
) => ReturnType<McpLauncher['createServer']>;
function launchFlags(draft: McpServerDraft, command: string | undefined, args: string[]) {
  const flags: McpImportCandidate['flags'] = [];
  const launch = draft.launch && normalizeLaunch(draft.launch, args).launch;
  if (launch && launch.kind !== 'binary' && (!launch.version || launch.version === 'latest'))
    flags.push('unpinned');
  if (command && runsShell(command, args)) flags.push('runs-shell');
  if (command && /\.(bat|cmd)$/i.test(command)) flags.push('windows-shim');
  return flags;
}
async function duplicate(d: McpLauncherDeps, draft: McpServerDraft) {
  const { scope } = draft;
  const ids = d.db.conn
    .prepare('SELECT id FROM mcp_servers WHERE scope_kind=? AND scope_id IS ?')
    .pluck()
    .all(scope.kind, scope.kind === 'workspace' ? null : scope.id) as string[];
  if (!ids.length) return false;
  const normalized = draft.launch ? normalizeLaunch(draft.launch, draft.args ?? []) : {};
  const { config } = await prepareFields(d, { ...draft, ...normalized }, { drop: true });
  return ids.some((id) => {
    const row = readServer(d, id);
    return configHash(config, row.pins, []) === row.hash;
  });
}
function stage(
  d: McpLauncherDeps,
  source: Source,
  scope: McpScope,
  label: string,
  raw: unknown,
): Staged {
  const { url, command, cwd, args, env, headers, http_headers } = input.parse(raw);
  if (
    Boolean(url) === Boolean(command) ||
    sensitive(command ?? '', d.redactor) ||
    sensitive(label, d.redactor)
  )
    throw new KodaError('mcp.import_parse_failed');
  const merged = { ...headers, ...http_headers };
  const name = label
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '-')
    .replace(/^[^a-z0-9]+/, '')
    .slice(0, 40);
  const draft = McpDraftSchema.parse({
    name,
    scope,
    cwd,
    transport: url ? 'http' : 'stdio',
    url,
    launch: command ? { kind: 'binary', command } : undefined,
    args,
    env: Object.keys(env).map((key) => ({ key })),
    headers: Object.keys(merged).map((name) => ({ name })),
  });
  const flags = launchFlags(draft, command, args);
  const secretArgs = args.flatMap((_, i) => (privateArg(args, i, d.redactor) ? [i] : []));
  const secretUrl = url && privateUrl(endpointUrl(url), d.redactor);
  if (secretArgs.length || secretUrl || Object.keys(env).length || Object.keys(merged).length)
    flags.push('has-secrets');
  const endpoint = url ? (secretUrl ? endpointUrl(url).origin + '/•••' : url) : (command ?? '');
  const view = {
    id: d.ids.ulid(),
    source,
    name,
    scope,
    endpoint,
    args: args.map((v, i) => (secretArgs.includes(i) ? '•••' : v)),
    envKeys: Object.keys(env),
    flags,
  };
  return { view, draft, values: { env, headers: merged, secretArgs } };
}
function selection(
  s: Staged,
  item: Parameters<McpLauncher['applyImport']>[0]['candidates'][number],
) {
  const draft = s.draft;
  const secretArgs = [...(s.values.secretArgs ?? []), ...(item.secretArgs ?? [])];
  s.values.secretArgs = secretArgs;
  if (draft.launch) {
    const normalized = normalizeLaunch(draft.launch, draft.args ?? []);
    if (normalized.launch.kind !== 'binary') {
      const offset = (draft.args?.length ?? 0) - normalized.args.length;
      if (secretArgs.some((i) => i < offset)) throw new KodaError('mcp.import_parse_failed');
      s.values.secretArgs = secretArgs.map((i) => i - offset);
      draft.launch = item.pinVersion
        ? { ...normalized.launch, version: item.pinVersion }
        : normalized.launch;
      draft.args = normalized.args;
    }
  }
  const values = {
    ...s.values,
    drop: !item.importSecrets,
  };
  return { draft, values };
}
export function createImports(d: McpLauncherDeps, create: Create) {
  const expiry = new Map<string, () => void>();
  function forget(id: string) {
    expiry.get(id)?.();
    expiry.delete(id);
    scans.delete(id);
  }
  const scans = new Map<string, Map<string, Staged>>();
  const scanImports: McpLauncher['scanImports'] = async (_, caller) => {
    const { sources, projects, scope } = locations(d);
    const views: McpImportCandidate[] = [];
    const staged = new Map<string, Staged>();
    function error(source: Source, target: McpScope) {
      if (views.length < 200)
        views.push({
          id: d.ids.ulid(),
          name: source,
          scope: target,
          source,
          endpoint: '',
          args: [],
          envKeys: [],
          flags: [],
          error: { key: 'mcp.import_parse_failed' },
        });
    }
    async function add(source: Source, target: McpScope, rows: Record<string, unknown>) {
      for (const [key, raw] of Object.entries(rows)) {
        if (views.length >= 200) break;
        try {
          const item = stage(d, source, target, key, raw);
          if (await duplicate(d, item.draft)) item.view.flags.push('duplicate');
          views.push(item.view);
          staged.set(item.view.id, item);
        } catch {
          error(source, target);
        }
      }
    }
    for (const [source, path, target] of sources) {
      if (views.length >= 200) break;
      try {
        const rows = await read(path, d.importRoot);
        if (!rows) continue;
        await add(source, target, source === 'codex' ? rows.mcp_servers : rows.mcpServers);
        if (source === 'claude-user')
          for (const [root, value] of Object.entries(rows.projects)) {
            const p = projects.find((p) => resolve(p.path) === resolve(root));
            if (p) await add('claude-project', scope(p.id), value.mcpServers);
          }
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') error(source, target);
      }
    }
    const id = caller.clientId;
    forget(id);
    scans.set(id, staged);
    expiry.set(
      id,
      d.clock.setTimer(600000, () => forget(id)),
    );
    return views;
  };
  const applyImport: McpLauncher['applyImport'] = async ({ candidates }, caller) => {
    const staged = scans.get(caller.clientId);
    forget(caller.clientId);
    const selected = candidates.filter((c) => c.include);
    if (
      selected.length > 100 ||
      selected.some((c) => !staged?.has(c.id)) ||
      new Set(selected.map((c) => c.id)).size !== selected.length
    )
      throw new KodaError('mcp.import_parse_failed');
    const value = [];
    for (const item of selected) {
      const s = staged?.get(item.id);
      if (!s) throw new KodaError('mcp.import_parse_failed');
      const { draft, values } = selection(s, item);
      value.push(
        (await create(draft, values, s.view.source, caller.signal ?? new AbortController().signal))
          .value,
      );
    }
    return { value, changeSeq: d.feed.head() };
  };
  return {
    scanImports,
    applyImport,
    clear: () => {
      for (const id of scans.keys()) forget(id);
    },
  };
}
