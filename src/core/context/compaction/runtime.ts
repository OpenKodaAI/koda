import { wrapUntrusted } from '../../tools';
import { sha256Hex } from '../tokens/estimates';
import { o200kCount } from '../tokens/tokenizer';
import type { ContextRun } from '../ports';

export function runtimeRoot(
  dir: string,
  run: Pick<ContextRun, 'instructionSource' | 'conversationId'>,
) {
  if (run.instructionSource !== 'external') return dir;
  return dir.replace(/[\\/]+$/, '') + '/external/' + run.conversationId + '/';
}
export interface RuntimeMessage {
  id: string;
  seq: number;
  author: string;
  name: string;
  text: string;
  tainted: boolean;
  attachments: string[];
}
/** The CLI adapter supplies the current branch of one delivering session, and commits the cursor only on turn.started. */
export function catchUp(input: {
  agentId: string;
  throughSeq: number;
  lastSeenSeq: number;
  rows: readonly RuntimeMessage[];
  onStarted: (seq: number, tainted: boolean) => void;
}) {
  const rows = input.rows.filter(
    (m) => m.seq > input.lastSeenSeq && m.seq <= input.throughSeq && m.author !== input.agentId,
  );
  const last = input.rows.findLast((m) => m.seq <= input.lastSeenSeq)?.id ?? '';
  const lines: string[] = [];
  const reserved = 32 + o200kCount(last);
  let used = reserved;
  let tainted = false;
  function block(omitted: number) {
    return (
      '<channel_transcript since="' +
      last +
      '">\n' +
      (omitted ? '[' + omitted + ' earlier messages omitted]\n' : '') +
      lines.join('\n') +
      '\n</channel_transcript>'
    );
  }
  for (let n = rows.length - 1; n >= 0; n--) {
    const m = rows[n]!;
    const text = [m.text, ...m.attachments]
      .join('\n')
      .replace(/<(\s*\/?\s*channel_transcript)/gi, '&lt;$1');
    const wrapped =
      m.tainted || (m.author !== 'person' && m.author !== 'system')
        ? wrapUntrusted(text, {
            id: sha256Hex(m.id).slice(0, 16),
            source: 'message:' + m.id,
            origin: null,
          })
        : text;
    lines.unshift('[' + m.name.replace(/[\r\n\]<>]/g, ' ') + ']: ' + wrapped);
    used += o200kCount(lines[0]!) + 1;
    if (used > 8000) {
      lines.shift();
      break;
    }
    tainted ||= m.tainted;
  }
  while (lines.length && o200kCount(block(rows.length - lines.length)) > 8000) lines.shift();
  return {
    preamble: rows.length ? block(rows.length - lines.length) : '',
    started: () => input.onStarted(Math.max(input.lastSeenSeq, input.throughSeq), tainted),
  };
}
