import { matchesGlob } from 'node:path';
import * as z from 'zod';
import { isSensitiveFile, SENSITIVE_NAMES } from '../../guardrails';
import { KodaError } from '../../kernel';
import type { SearchMatch, SearchOpts } from '../../workspace';
import { defineTool } from '../registry/spec';
import { FILE_BASE, resolveFor } from './common';

/** `list_dir` and `search_files` (L08 §5.10). */

export const MAX_LIST_ENTRIES = 1000;

const ListInput = z
  .object({
    path: z.string().min(1).max(4096).default('.'),
    depth: z.number().int().min(1).max(5).default(1),
    include_hidden: z.boolean().default(false),
    glob: z.string().min(1).max(256).optional(),
  })
  .strict();

interface ListOutput {
  entries: { name: string; kind: string; size: number; mtime: number }[];
  truncated: boolean;
}

export function listDirTool() {
  return defineTool<z.infer<typeof ListInput>, ListOutput>({
    ...FILE_BASE,
    name: 'list_dir',
    description:
      'List a directory (depth 1–5). Entries ignored by .gitignore are skipped; at most 1,000 entries.',
    input: ListInput,
    classes: ['read'],
    taints: false,
    concurrency: 'parallel',
    view: {
      kind: 'read',
      labelKey: 'tool.label.read',
      activityKey: 'tool.activity.reading',
      target: (i) => i.path,
    },
    async execute(input, ctx) {
      const { real, inRoots } = await resolveFor(ctx, input.path, 'read');
      const stat = await ctx.scope.workspace.lstat(real);
      if (!stat) throw new KodaError('fs.not_found', { params: { path: input.path } });
      const entries: ListOutput['entries'] = [];
      let cursor: string | undefined;
      let truncated = false;
      do {
        const page = await ctx.scope.workspace.listDir(real, {
          depth: input.depth,
          hidden: input.include_hidden,
          limit: MAX_LIST_ENTRIES,
          ...(cursor ? { cursor } : {}),
        });
        for (const e of page.items) {
          if (input.glob && !matchesGlob(e.name, input.glob)) continue;
          if (entries.length >= MAX_LIST_ENTRIES) {
            truncated = true;
            break;
          }
          entries.push({ name: e.name, kind: e.kind, size: e.size, mtime: e.mtimeMs });
        }
        cursor = page.nextCursor ?? undefined;
        if (!input.glob && page.truncated) truncated = true;
      } while (cursor && !truncated && input.glob);
      const output = { entries, truncated };
      return {
        output,
        ...(inRoots ? {} : { untrusted: { source: 'list_dir', origin: real } }),
      };
    },
  });
}

const SearchInput = z
  .object({
    pattern: z.string().min(1).max(1024),
    mode: z.enum(['content', 'names']).default('content'),
    path: z.string().min(1).max(4096).default('.'),
    glob: z.string().min(1).max(256).optional(),
    case_sensitive: z.boolean().default(false),
    context_lines: z.number().int().min(0).max(5).default(0),
    max_results: z.number().int().min(1).max(1000).default(200),
  })
  .strict();

interface SearchOutput {
  matches: SearchMatch[];
  truncated: boolean;
  /** Files that were not searched. A `read_file` of one asks. Only when there are some. */
  sensitive_left_out?: number;
}

export function searchFilesTool() {
  return defineTool<z.infer<typeof SearchInput>, SearchOutput>({
    ...FILE_BASE,
    name: 'search_files',
    description:
      'Search file contents with a regular expression (ripgrep syntax), or file names with a glob when mode is "names". .gitignore is respected.',
    input: SearchInput,
    classes: ['read'],
    taints: false,
    concurrency: 'parallel',
    view: {
      kind: 'search',
      labelKey: 'tool.label.searched',
      activityKey: 'tool.activity.searching',
      target: (i) => i.pattern,
    },
    async execute(input, ctx) {
      const { real, inRoots } = await resolveFor(ctx, input.path, 'read');
      const matches: SearchMatch[] = [];
      let truncated = false;
      const uncovered = ctx.scope.leavesOut?.() ?? isSensitiveFile;
      // The root itself was decided with the call.
      const skip = (path: string) => path !== '' && uncovered(`${real}/${path}`);
      const { workspace } = ctx.scope;
      const search: SearchOpts = {
        root: real,
        pattern: input.pattern,
        mode: input.mode,
        ...(input.glob ? { glob: input.glob } : {}),
        caseSensitive: input.case_sensitive,
        contextLines: input.context_lines,
        maxResults: input.max_results + 1,
        skip,
        signal: ctx.signal,
      };
      for await (const m of workspace.search(search)) {
        if (matches.length >= input.max_results) {
          truncated = true;
          break;
        }
        matches.push(m);
      }
      let leftOut = 0;
      if (input.mode === 'content') {
        // Counted by name, never by what matched: that would tell what is in them, guess by guess.
        const named = { pattern: SENSITIVE_NAMES, mode: 'names', caseSensitive: false } as const;
        for await (const m of workspace.search({ ...search, ...named, maxResults: 1000 }))
          if (skip(m.path)) leftOut += 1;
      }
      return {
        output: {
          matches,
          truncated,
          ...(leftOut > 0 ? { sensitive_left_out: leftOut } : {}),
        },
        ...(inRoots ? {} : { untrusted: { source: 'search_files', origin: real } }),
      };
    },
  });
}
