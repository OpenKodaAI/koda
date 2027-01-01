import type { SourceControlView } from '@koda/contracts/entities/code';
import * as z from 'zod';

export const Request = z.strictObject({
  kind: z.enum(['status', 'numstat']),
  data: z.string().max(32 * 1024 * 1024),
});
type Change = SourceControlView['changes'][number];
const offsets = new Map([
  ['?', 1],
  ['1', 8],
  ['2', 9],
  ['u', 10],
]);
function change(line: string, previousPath: string | undefined) {
  const fields = line.split(' ');
  const kind = fields[0] ?? '';
  const offset = offsets.get(kind);
  if (!offset || (kind === '2' && !previousPath)) throw new Error('Malformed Git status');
  const path = fields.slice(offset).join(' ');
  if (!path) throw new Error('Missing path');
  const changes: Change[] = [];
  const mode = fields[kind === 'u' ? 6 : 5];
  const reveal =
    restrictedName(path) ||
    (kind !== '?' && (mode === '100755' || mode === '120000' || mode === '160000'));
  const basic = {
    path,
    added: 0,
    removed: 0,
    ...(previousPath ? { previousPath } : {}),
    ...(reveal ? { revealOnly: true } : {}),
  };
  if (kind === '?' || kind === 'u') {
    changes.push({ ...basic, staged: false, status: kind === '?' ? 'untracked' : 'conflicted' });
    return changes;
  }
  for (const [index, flag] of [...(fields[1] ?? '')].entries()) {
    if (flag === '.') continue;
    changes.push({
      ...basic,
      staged: index === 0,
      status:
        flag === 'A' ? 'added' : flag === 'D' ? 'deleted' : flag === 'R' ? 'renamed' : 'modified',
    });
  }

  return changes;
}
export function restrictedName(path: string) {
  return (
    !/\.(md|txt|csv|tsv|json|toml|yaml|yml|xml|pdf|png|jpg|jpeg|gif|webp|ts|tsx|jsx|css|rs|go|java|cpp|c|h)$/i.test(
      path,
    ) || /\.app\//i.test(path)
  );
}
export function porcelain(data: string) {
  const changes: Change[] = [],
    ignored: string[] = [];
  const branchInfo = { head: '', branch: '', ahead: 0, behind: 0, upstream: false };
  function header(line: string) {
    const [, key, val, minus] = line.split(' ');
    if (key === 'branch.oid' && val !== '(initial)') branchInfo.head = val ?? '';
    if (key === 'branch.head') branchInfo.branch = val === '(detached)' ? 'HEAD' : (val ?? '');
    // A pruned branch still has a configured name. Only the counts prove the ref exists.
    if (key === 'branch.ab') {
      branchInfo.upstream = true;
      branchInfo.ahead = Number(val);
      branchInfo.behind = -Number(minus);
    }
  }
  const records = data.split('\0');
  for (let i = 0; i < records.length; i++) {
    const line = records[i];
    if (!line) continue;
    if (line.startsWith('# ')) {
      header(line);
      continue;
    }
    if (line.startsWith('! ')) {
      ignored.push(line.slice(2));
      continue;
    }
    changes.push(...change(line, line.startsWith('2 ') ? records[++i] : undefined));
  }
  return { changes, ignored, ...branchInfo };
}
export function numstat(data: string) {
  const rows = data.split('\0');
  const map = new Map<string, { added: number; removed: number }>();
  for (let i = 0; i < rows.length - 1; i++) {
    const [plus, minus, ...rest] = (rows[i] ?? '').split('\t');
    const name = rest.join('\t') || rows[(i += 2)];
    if (name) map.set(name, { added: Number(plus) || 0, removed: Number(minus) || 0 });
  }

  return [...map.entries()];
}
