/** Values between JavaScript and SQLite, with the rules and the messages of better-sqlite3. */
import type { SQLInputValue, SQLOutputValue } from 'node:sqlite';
import type { Scan } from './sql.ts';

/** `node:sqlite` binds an empty blob without memory as NULL, so it gets a place in some. */
const EMPTY = Buffer.alloc(1).subarray(0, 0);

const bytesOf = (view: ArrayBufferView) =>
  Buffer.from(view.buffer, view.byteOffset, view.byteLength);

/** Undefined: SQLite has nothing for this value. */
function toSql(value: unknown): SQLInputValue | undefined {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number' || typeof value === 'string') return value;
  if (typeof value === 'bigint') return value;
  if (!ArrayBuffer.isView(value)) return undefined;
  return value.byteLength === 0 ? EMPTY : bytesOf(value);
}

const tooBig = (value: unknown) => typeof value === 'bigint' && BigInt.asIntN(64, value) !== value;

export function fromSql(value: SQLOutputValue | undefined, safe: boolean): unknown {
  if (typeof value === 'bigint') return safe ? value : Number(value);
  return ArrayBuffer.isView(value) ? bytesOf(value) : value;
}

/** What a function of Koda gives back to SQLite. */
export function resultOf(name: string, value: unknown): SQLInputValue {
  const result = toSql(value);
  const wrong = tooBig(value) ? 'a bigint that was too big' : 'an invalid value';
  if (result === undefined || tooBig(value))
    throw new TypeError(`User-defined function ${name}() returned ${wrong}`);
  return result;
}

function isPlain(value: object): boolean {
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === null || Object.getPrototypeOf(prototype) === null;
}

export interface Bound {
  named: Record<string, SQLInputValue>;
  anonymous: SQLInputValue[];
}

export function bind(args: readonly unknown[], { named, anonymous }: Scan): Bound {
  const bound: Bound = { named: {}, anonymous: [] };
  let object = false;
  const value = (given: unknown): SQLInputValue => {
    if (tooBig(given)) throw new RangeError('The bound string, buffer, or bigint is too big');
    const result = toSql(given);
    if (result !== undefined) return result;
    throw new TypeError('SQLite3 can only bind numbers, strings, bigints, buffers, and null');
  };
  const push = (given: unknown) => {
    const result = value(given);
    if (bound.anonymous.length === anonymous)
      throw new RangeError('Too many parameter values were provided');
    bound.anonymous.push(result);
  };
  for (const arg of args) {
    if (Array.isArray(arg)) arg.forEach(push);
    else if (typeof arg !== 'object' || arg === null || ArrayBuffer.isView(arg)) push(arg);
    else if (isPlain(arg)) {
      if (object)
        throw new TypeError('You cannot specify named parameters in two different objects');
      object = true;
      const given = arg as Record<string, unknown>;
      for (const name of named) {
        const key = name.slice(1);
        if (!Object.hasOwn(given, key)) throw new RangeError(`Missing named parameter "${key}"`);
        bound.named[name] = value(given[key]);
      }
    } else if (named.length > 0)
      throw new TypeError('Named parameters can only be passed within plain objects');
    else push(arg);
  }
  if (named.length > 0 && !object) throw new TypeError('Missing named parameters');
  if (bound.anonymous.length < anonymous)
    throw new RangeError('Too few parameter values were provided');
  return bound;
}
