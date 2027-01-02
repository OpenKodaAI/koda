import { revealOnly } from './reveal';
import { extname } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { DiffFileSchema, StashSchema, type SourceControlView } from '@koda/contracts/entities/code';
import { KodaError, toIso } from '../../kernel';
import type { WorkspaceStat } from '../../workspace';
import type { ProjectService, WorkingCopy } from '../ports';
import type { ProjectsDeps } from './ports';
import { commands, contained, inGroups, readPair } from './shared';
import type { Catalog } from './catalog';
import { parseStatus } from './parse-status';
import { patchLines, trackedPatch } from './patch';
const languages: Record<string, string> = {
  ts: 'typescript',
  tsx: 'tsx',
  js: 'javascript',
  jsx: 'jsx',
  md: 'markdown',
  py: 'python',
  rb: 'ruby',
  rs: 'rust',
  sh: 'bash',
  yml: 'yaml',
};
const DISPLAY_BYTES = 1024 * 1024;
const CHANGED_LINES = 5000;
type Change = SourceControlView['changes'][number];
type Hunk = ReturnType<typeof DiffFileSchema.parse>['hunks'][number];

function parseHunks(data: string) {
  // A retained slice or regexp match can keep an oversized patch alive. Preserve UTF-16 units.
  function keep(value: string) {
    return data.length > DISPLAY_BYTES ? Buffer.from(value, 'utf16le').toString('utf16le') : value;
  }

  const hunks: Hunk[] = [];
  let hunk: Hunk | undefined,
    added = 0,
    removed = 0,
    left = 0,
    right = 0,
    truncated = false,
    bytes = 0;
  // A line ends at `\n` alone: a carriage return inside of a text starts no line of the patch.
  const binary = /(?:^|\n)(?:Binary files |GIT binary patch)/.test(data);
  if (!binary)
    for (const line of patchLines(data)) {
      bytes += Buffer.byteLength(line) + 1;
      if (bytes > DISPLAY_BYTES || added + removed >= CHANGED_LINES) {
        truncated = true;
        break;
      }
      const header =
        line.startsWith('@@ ') && /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(keep(line));
      if (header) {
        left = Number(header[1]);
        right = Number(header[2]);
        hunk = { header: header.input.slice(0, 4096), lines: [] };
        hunks.push(hunk);
        continue;
      }
      if (!hunk) continue;
      const content = keep(line.slice(1));
      if (line.startsWith('+')) {
        added++;
        hunk.lines.push({ kind: 'add', newNumber: right++, content });
      } else if (line.startsWith('-')) {
        removed++;
        hunk.lines.push({ kind: 'del', oldNumber: left++, content });
      } else if (line.startsWith(' '))
        hunk.lines.push({ kind: 'context', oldNumber: left++, newNumber: right++, content });
    }
  return { added, removed, binary, truncated, hunks };
}

export function parseDiff(change: Change, data: string) {
  const { path, previousPath } = change;
  const ext = extname(path).slice(1).toLowerCase();
  const language = languages[ext] ?? (ext || 'text');
  const result = DiffFileSchema.safeParse({
    path,
    previousPath,
    status:
      change.status === 'untracked'
        ? 'added'
        : change.status === 'conflicted'
          ? 'modified'
          : change.status,
    language,
    ...parseHunks(data),
  });
  if (!result.success) throw new KodaError('core.internal');
  return result.data;
}

async function finishDiff(
  d: ProjectsDeps,
  file: string,
  change: Change,
  data: string,
  before: WorkspaceStat | null,
  signal?: AbortSignal,
) {
  const regular = before?.kind === 'file';
  async function currentFile() {
    signal?.throwIfAborted();
    const deleted = change.status === 'deleted';
    if (deleted && change.staged) return null;
    const current = await d.workspace.lstat(file);
    if (!change.staged && (!isDeepStrictEqual(before, current) || (deleted && regular)))
      throw new KodaError('code.hash_stale');
    return deleted ? null : current;
  }
  const after = await currentFile();
  signal?.throwIfAborted();
  const parsed = parseDiff(change, d.redact(data));
  if (after) parsed.revealOnly = await revealOnly(d, file, change.path);
  // Checking the executable header is another asynchronous read that can race an editor.
  if (regular) await currentFile();
  signal?.throwIfAborted();
  return parsed;
}

export function details(
  d: ProjectsDeps,
  c: Catalog,
): Pick<ProjectService, 'diff' | 'stashList' | 'openInEditor'> {
  return {
    async diff({ worktreeId, path, staged, contextLines = 3 }, { signal }) {
      const w = c.checkout(worktreeId),
        run = commands(d, w.root, signal);
      const file = await contained(d, w.root, path);
      async function listing(paths: string[]) {
        const out = await c.panelStatus.run(w.worktreeId, () =>
          run([
            'status',
            '--porcelain=v2',
            '-z',
            '--untracked-files=all',
            '--find-renames',
            '--',
            ...paths,
          ]),
        );
        return (await parseStatus(d.clock, out.data, signal)).changes;
      }
      async function patch(previousPath?: string) {
        if (previousPath) await contained(d, w.root, previousPath);
        return trackedPatch(run, [
          'diff',
          '--no-ext-diff',
          '--no-textconv',
          '--no-color',
          '--find-renames',
          '-z',
          '--unified=' + contextLines,
          ...(staged ? ['--cached'] : []),
          '--',
          ...(previousPath ? [previousPath] : []),
          path,
        ]);
      }
      async function selectedChange() {
        let changes = await listing([path]);
        // A pathspec can turn a rename into an apparent addition or deletion.
        if (
          changes.some((v) => v.path === path && (v.status === 'added' || v.status === 'deleted'))
        )
          changes = await listing([]);
        const selected = changes.find((v) => v.staged === staged && v.path === path);
        if (!selected) throw new KodaError('git.path_not_changed');
        return selected;
      }
      // A directory pathspec can include other files. Only overlap reads for a contained file.
      const before = staged ? null : await d.workspace.lstat(file);
      const regular = before?.kind === 'file';
      const [change, working] = await readPair(
        selectedChange(),
        Promise.resolve(regular ? patch() : undefined),
      );
      let data: string;
      if (change.status === 'untracked') {
        const bytes = Buffer.from(
          await d.workspace.readFile(file, { offset: 0, length: DISPLAY_BYTES + 1 }),
        );
        const lines = bytes.toString().replace(/\n$/, '').split('\n');
        data = bytes.includes(0)
          ? 'GIT binary patch'
          : '@@ -0,0 +1,' + lines.length + ' @@\n+' + lines.join('\n+');
      } else data = !working || change.previousPath ? await patch(change.previousPath) : working;
      return finishDiff(d, file, change, data, before, signal);
    },
    stashList({ worktreeId }, { signal }) {
      return stashes(d, c.checkout(worktreeId), signal);
    },
    async openInEditor({ worktreeId, path }) {
      const w = c.resolve(worktreeId);
      if (w.hostId) throw new KodaError('code.path_denied', { params: { reason: 'host' } });
      const file = await contained(d, w.root, path);
      const reveal = await revealOnly(d, file, path);
      await d.open(await contained(d, w.root, path), reveal);
      return { value: { ok: true, revealed: reveal }, changeSeq: d.feed.head() };
    },
  };
}
export async function stashes(d: ProjectsDeps, w: WorkingCopy, signal?: AbortSignal) {
  const run = commands(d, w.root, signal);
  const rows = (await run(['stash', 'list', '-100', '-z', '--format=%at%x00%gs'])).data.split('\0');
  const indexes = Array.from({ length: Math.floor(rows.length / 2) }, (_, index) => index);
  return inGroups(
    indexes,
    async (index) => {
      const i = index * 2;
      const files = (
        await run([
          'stash',
          'show',
          '--include-untracked',
          '--name-only',
          '-z',
          'stash@{' + index + '}',
        ])
      ).data
        .split('\0')
        .filter(Boolean).length;
      return StashSchema.parse({
        index,
        files,
        at: toIso(Number(rows[i]) * 1000),
        message: d.redact(rows[i + 1] ?? '').slice(0, 65536),
      });
    },
    8,
  );
}
