import * as z from 'zod';
import { KodaError } from '../../kernel';
import { createHash } from 'node:crypto';
import { estimateTokens } from '../registry/definition';
import { defineTool, type ToolCtx, type ToolResult } from '../registry/spec';
import type { WorkspaceStat } from '../../workspace';
import { convertedFile, needsConversion, type FileMedia } from './media';
import { FILE_BASE, resolveFor, type FileToolDeps } from './common';

/** `read_file` and `read_tool_output` (L08 §5.10, §5.4, §5.5). */

const READ_LABEL = { labelKey: 'tool.label.read', activityKey: 'tool.activity.reading' };

const ReadFileInput = z
  .object({
    path: z.string().min(1).max(4096),
    offset_line: z.number().int().min(1).default(1),
    limit_lines: z.number().int().min(1).max(10_000).default(2000),
  })
  .strict();

export interface ReadFileOutput {
  path: string;
  content: string;
  total_lines: number;
  next_offset?: number;
  mime: string;
  sha256: string;
}

/** Bytes read per range while paging a file (adv-m3 tools #8). */
export const READ_CHUNK_BYTES = 1024 * 1024;
/** The most characters of one line kept while paging (longer lines are cut). */
const LINE_CAP = 1024 * 1024;

function takeConvertedLines(content: string, take: (line: string) => void) {
  for (let from = 0; from < content.length;) {
    const end = content.indexOf('\n', from);
    take(content.slice(from, Math.min(end < 0 ? content.length : end, from + LINE_CAP)));
    if (end < 0) break;
    from = end + 1;
  }
}

/**
 * The lines of a file streamed by range (adv-m3 tools #8): memory stays bounded by one chunk and
 * the page, whatever the file's size; the whole file is still hashed and its lines counted. The
 * call's signal (timeout, stop) ends a long scan.
 */
async function pageLines(
  ctx: ToolCtx,
  real: string,
  stat: WorkspaceStat,
  want: { start: number; limit: number; budget: number },
  media?: FileMedia,
): Promise<{ taken: string[]; totalLines: number; sha256: string; mime: string }> {
  const size = stat.size;
  const ws = ctx.scope.workspace;
  const hash = createHash('sha256');
  const decoder = new TextDecoder();
  const taken: string[] = [];
  let chars = 0;
  let full = false;
  let line = 0;
  let carry = '';
  const take = (text: string) => {
    if (!full && line >= want.start && taken.length < want.limit) {
      if (taken.length > 0 && chars + text.length + 1 > want.budget) full = true;
      else {
        taken.push(text);
        chars += text.length + 1;
      }
    }
    line += 1;
  };
  for (let offset = 0; offset < size; offset += READ_CHUNK_BYTES) {
    if (ctx.signal.aborted) throw new KodaError('tool.timeout');
    const bytes = await ws.readFile(real, { offset, length: READ_CHUNK_BYTES });
    if (bytes.length === 0) break;
    if (offset === 0 && needsConversion(bytes)) {
      const { mime, content, sha256 } = await convertedFile(media, ctx, real, stat, bytes);
      takeConvertedLines(content, take);
      return { taken, totalLines: line, sha256, mime };
    }
    hash.update(bytes);
    const parts = decoder.decode(bytes, { stream: true }).split('\n');
    // One line is held at most to `LINE_CAP` chars: a file that is one huge line stays bounded.
    const head = parts.shift() ?? '';
    if (carry.length < LINE_CAP) carry += head.slice(0, LINE_CAP - carry.length);
    if (parts.length === 0) continue;
    take(carry);
    carry = parts.pop() ?? '';
    for (const part of parts) take(part.slice(0, LINE_CAP));
    carry = carry.slice(0, LINE_CAP);
  }
  if (carry.length < LINE_CAP) carry += decoder.decode().slice(0, LINE_CAP - carry.length);
  if (carry !== '') take(carry);
  return { taken, totalLines: line, sha256: hash.digest('hex'), mime: 'text/plain' };
}

/**
 * Whole lines from `offset_line` up to `limit_lines` and the result budget (never head/tail
 * truncated, §5.4). Text streams by range regardless of size. Document and image conversion
 * uses a bounded snapshot so only the bytes that passed the Workspace checks reach a worker.
 */
export function readFileTool(deps: FileToolDeps) {
  return defineTool<z.infer<typeof ReadFileInput>, ReadFileOutput>({
    ...FILE_BASE,
    name: 'read_file',
    description:
      'Read text, PDF, Office documents or images. Returns whole lines starting at offset_line (1-based), at most limit_lines; when more remain, next_offset is the line to continue from.',
    input: ReadFileInput,
    classes: ['read'],
    taints: false,
    concurrency: 'parallel',
    view: { kind: 'read', ...READ_LABEL, target: (i) => i.path },
    async execute(input, ctx): Promise<ToolResult<ReadFileOutput>> {
      const { real, inRoots } = await resolveFor(ctx, input.path, 'read');
      const ws = ctx.scope.workspace;
      const stat = await ws.lstat(real);
      if (!stat) throw new KodaError('fs.not_found', { params: { path: input.path } });
      if (stat.kind !== 'file') {
        throw new KodaError('tool.invalid_input', { detail: 'not a regular file' });
      }
      const { taken, totalLines, sha256, mime } = await pageLines(
        ctx,
        real,
        stat,
        {
          start: input.offset_line - 1,
          limit: input.limit_lines,
          budget: FILE_BASE.maxResultTokens * 3.5 * 0.9,
        },
        deps.media?.(),
      );
      deps.ledger.record(ctx.sessionId, real, stat.mtimeMs);
      const start = input.offset_line - 1;
      const next = start + taken.length;
      const output: ReadFileOutput = {
        path: input.path,
        content: taken.join('\n'),
        total_lines: totalLines,
        ...(next < totalLines ? { next_offset: next + 1 } : {}),
        mime,
        sha256,
      };
      const outside = !inRoots || deps.taint.fileTainted(real, sha256, ctx.scope.hostId);
      return {
        output,
        text: JSON.stringify(output),
        selfLimited: estimateTokens(JSON.stringify(output)) <= FILE_BASE.maxResultTokens,
        ...(outside ? { untrusted: { source: 'read_file', origin: real } } : {}),
      };
    },
  });
}

const ReadOutputInput = z
  .object({
    ref: z.string().regex(/^(blb|stp)_[0-9A-Za-z]{1,128}$/),
    offset: z.number().int().min(0).default(0),
    limit_bytes: z.number().int().min(1).max(64_000).default(32_000),
  })
  .strict();

/** Pages a stored result back byte-identical; keeps the source's `untrusted` mark (§5.5). */
export function readToolOutputTool(deps: FileToolDeps) {
  return defineTool<z.infer<typeof ReadOutputInput>, { text: string; next_offset?: number }>({
    ...FILE_BASE,
    name: 'read_tool_output',
    description:
      'Page through the full output of an earlier tool call whose result was truncated. ref is the blb_ id from the truncation notice (or the call id); offset and next_offset are byte offsets.',
    input: ReadOutputInput,
    classes: ['read'],
    taints: false,
    concurrency: 'parallel',
    maxResultTokens: 12_000,
    view: { kind: 'read', ...READ_LABEL, target: (i) => i.ref },
    async execute(input, ctx) {
      const { page, source } = await deps.results.pageRef(
        input.ref,
        ctx.sessionId,
        input.offset,
        input.limit_bytes,
        ctx.stepId,
      );
      const output = {
        text: page.text,
        ...(page.nextOffset !== null ? { next_offset: page.nextOffset } : {}),
      };
      const footer = page.nextOffset !== null ? `\n[next_offset: ${page.nextOffset}]` : '';
      return {
        output,
        text: `${page.text}${footer}`,
        selfLimited: true,
        ...(source.untrusted
          ? {
              untrusted: {
                source: source.toolName,
                origin: source.target,
                ownerRecorded:
                  source.toolName === 'read_attachment' || source.toolName === 'knowledge_search',
              },
            }
          : {}),
      };
    },
  });
}
