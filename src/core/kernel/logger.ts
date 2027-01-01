import type { Clock } from './clock';
import { toIso } from './clock';

/**
 * Structured JSON-lines logger. Every record passes through a redaction hook before it reaches a
 * sink, so secrets never reach a log (AGENTS.md rule 6, L03 §5.6).
 */
export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVELS: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export type LogFields = Record<string, unknown>;

export interface LogRecord extends LogFields {
  at: string;
  level: LogLevel;
  msg: string;
}

export type LogSink = (record: LogRecord) => void;
export type Redactor = (record: LogRecord) => LogRecord;

export interface Logger {
  debug(msg: string, fields?: LogFields): void;
  info(msg: string, fields?: LogFields): void;
  warn(msg: string, fields?: LogFields): void;
  error(msg: string, fields?: LogFields): void;
  child(bindings: LogFields): Logger;
}

export interface LoggerOptions {
  clock: Clock;
  sinks: LogSink[];
  level?: LogLevel;
  redact?: Redactor;
  bindings?: LogFields;
}

const SECRET_KEY = /pass(word|phrase)?|secret|token|api[-_]?key|authorization|cookie|credential/i;
const SECRET_VALUE =
  /\b(sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9]{20,}|xox[abpr]-[A-Za-z0-9-]{10,})/g;
const REDACTED = '[redacted]';
const TRUNCATED = '[truncated]';
/** Objects nested deeper than this are not walked, so they are replaced, never passed through. */
const MAX_DEPTH = 4;

function redactValue(key: string, value: unknown, depth: number): unknown {
  if (SECRET_KEY.test(key)) return REDACTED;
  if (typeof value === 'string') return value.replace(SECRET_VALUE, REDACTED);
  if (typeof value !== 'object' || value === null) return value;
  if (depth > MAX_DEPTH) return TRUNCATED;
  if (Array.isArray(value)) return value.map((v) => redactValue('', v, depth + 1));
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [k, redactValue(k, v, depth + 1)]),
  );
}

/** Default redaction: masks values under secret-looking keys and known token formats. */
export const defaultRedactor: Redactor = (record) => {
  const out: LogRecord = { at: record.at, level: record.level, msg: record.msg };
  for (const [key, value] of Object.entries(record)) {
    if (key === 'at' || key === 'level' || key === 'msg') continue;
    out[key] = redactValue(key, value, 0);
  }
  out.msg = record.msg.replace(SECRET_VALUE, REDACTED);
  return out;
};

function serialiseError(value: unknown): unknown {
  if (!(value instanceof Error)) return value;
  return { name: value.name, message: value.message, stack: value.stack };
}

/** A logger that also reports how many lines its sinks dropped (shared with its children). */
export interface CountingLogger extends Logger {
  /** Lines a sink failed to take (disk full, deleted log dir, closed stream) or not redactable. */
  dropped(): number;
}

/**
 * Logging never throws into its caller: a record that cannot be built or redacted is dropped, and
 * each sink that throws (ENOSPC, EACCES, a deleted `logs/`) loses that line only. Both are counted.
 */
export function createLogger(options: LoggerOptions): CountingLogger {
  return build(options, { dropped: 0 });
}

function build(options: LoggerOptions, counter: { dropped: number }): CountingLogger {
  const min = LEVELS[options.level ?? 'info'];
  const redact = options.redact ?? defaultRedactor;
  const bindings = options.bindings ?? {};

  const write = (level: LogLevel, msg: string, fields: LogFields = {}) => {
    if (LEVELS[level] < min) return;
    let record: LogRecord;
    try {
      const extra = Object.fromEntries(
        Object.entries(fields).map(([k, v]) => [k, serialiseError(v)]),
      );
      record = redact({ ...bindings, ...extra, at: toIso(options.clock.now()), level, msg });
    } catch {
      counter.dropped += options.sinks.length;
      return;
    }
    for (const sink of options.sinks) {
      try {
        sink(record);
      } catch {
        counter.dropped += 1;
      }
    }
  };

  return {
    debug: (msg, fields) => write('debug', msg, fields),
    info: (msg, fields) => write('info', msg, fields),
    warn: (msg, fields) => write('warn', msg, fields),
    error: (msg, fields) => write('error', msg, fields),
    child: (more) => build({ ...options, bindings: { ...bindings, ...more } }, counter),
    dropped: () => counter.dropped,
  };
}

/** Collects records in memory (tests). */
export function memorySink(): LogSink & { records: LogRecord[] } {
  const records: LogRecord[] = [];
  const sink = (record: LogRecord) => {
    records.push(record);
  };
  return Object.assign(sink, { records });
}

/** Writes JSON lines to a stream-like target (stderr, a file stream). */
export function streamSink(target: { write(line: string): unknown }): LogSink {
  return (record) => {
    target.write(`${JSON.stringify(record)}\n`);
  };
}
