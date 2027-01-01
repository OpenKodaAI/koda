import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { McpLogItemSchema, type McpLogItem } from '@koda/contracts/entities/connection-flows';
import { eventBuffer, toIso, type Clock } from '../../kernel';
import type { SecretRedactor } from '../../secrets';

const limit = 1024 * 1024;
/** What a failed test of a server shows of its own words: the last lines, none of them long. */
const LAST = { lines: 20, chars: 500 };
export function createLogs(
  d: { logs: string; clock: Clock; redactor: SecretRedactor },
  id: string,
) {
  const path = join(d.logs, id + '.log');
  const history: McpLogItem[] = [];
  for (const file of [path + '.2', path + '.1', path]) {
    try {
      if (!existsSync(file) || statSync(file).size > limit) continue;
      const lines = readFileSync(file, 'utf8').split('\n');
      for (const line of lines) {
        if (!line) continue;
        const item = McpLogItemSchema.safeParse(JSON.parse(line));
        if (item.success) history.push(d.redactor.redactValue(item.data));
      }
    } catch {
      continue;
    }
  }
  const said: string[] = [];
  let seq = history.at(-1)?.seq ?? 0;
  const buffer = eventBuffer<McpLogItem>(d.clock, 2000, seq - history.length);
  for (const item of history) buffer.push(item);
  function append(text: string, source: McpLogItem['source'] = 'koda') {
    if (!text) return;
    const item = {
      seq: ++seq,
      at: toIso(d.clock.now()),
      level: source === 'stderr' ? ('warn' as const) : ('info' as const),
      source,
      text: d.redactor.redact(text).text.slice(0, 8192),
    };
    buffer.push(item);
    if (source === 'stderr' && item.text.trim()) said.push(item.text.slice(0, LAST.chars));
    if (said.length > LAST.lines) said.shift();
    try {
      mkdirSync(d.logs, { recursive: true, mode: 0o700 });
      const line = JSON.stringify(item) + '\n';
      if (existsSync(path) && statSync(path).size + Buffer.byteLength(line) > limit) {
        if (existsSync(path + '.1')) renameSync(path + '.1', path + '.2');
        renameSync(path, path + '.1');
      }
      appendFileSync(path, line, { mode: 0o600 });
    } catch {
      // A disk error must not abandon a live process. The in-memory stream remains available.
    }
  }
  function stderr(pipe: Readable | null, privateFields: string[]) {
    if (!pipe) return;
    const stream = d.redactor.stream('child:' + id);
    let pending = '';
    function push(s: string, last = false) {
      pending += s;
      const lines = pending.split('\n');
      pending = last ? '' : (lines.pop() ?? '');
      if (pending.length > 32768) {
        lines.push(pending.slice(0, 8192));
        pending = '';
      }
      for (const line of lines) {
        let safe = line;
        for (const value of privateFields) if (value) safe = safe.replaceAll(value, '•••');
        append(safe, 'stderr');
      }
    }
    pipe.setEncoding('utf8');
    pipe.on('data', (s: string) => push(stream.push(s)));
    pipe.once('end', () => push(stream.end(), true));
  }
  return {
    append,
    stderr,
    /** The last lines that the program wrote to its error output since it started. */
    said: (): readonly string[] => said,
    read: buffer.read,
    close: buffer.close,
  };
}
export type ServerLogs = ReturnType<typeof createLogs>;
