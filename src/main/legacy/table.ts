import snappy from 'snappyjs';
import { type Budget, Bytes, MAX_KEY, valid, verifyCrc, type Visit } from './bytes';

const FOOTER = 48;
const MAGIC = 0xdb4775248b80fb57n;
const TRAILER = 5;
const MAX_BLOCK = 16 << 20;

function handle(source: Bytes) {
  return { offset: source.integer(), length: source.integer() };
}

function block(file: Buffer, ref: ReturnType<typeof handle>, before: number, budget: Budget) {
  const { offset, length } = ref;
  const end = offset + length;
  valid(end + TRAILER <= before && length <= MAX_BLOCK);
  verifyCrc(file.readUInt32LE(end + 1), file.subarray(offset, end + 1));
  const raw = file.subarray(offset, end);
  const type = file[end];
  valid(type === 0 || type === 1);
  let data = raw;
  if (type === 1) {
    const size = new Bytes(raw).integer();
    valid(size > 0 && size <= Math.min(MAX_BLOCK, budget.remaining));
    data = snappy.uncompress(raw, size);
    valid(data.length === size);
  }
  budget.decoded(data.length);
  return data;
}

function* pairs(data: Buffer, budget: Budget) {
  const count = data.readUInt32LE(data.length - 4);
  const start = data.length - 4 * (count + 1);
  valid(count >= 1 && start >= 0 && data.readUInt32LE(start) === 0);
  const stream = new Bytes(data.subarray(0, start));
  let previous: Buffer = Buffer.alloc(0),
    restart = 0;
  while (stream.remaining) {
    budget.entry();
    const offset = stream.offset;
    const shared = stream.integer(),
      suffix = stream.integer(),
      size = stream.integer();
    if (restart < count) {
      const next = data.readUInt32LE(start + 4 * restart);
      valid(next >= offset);
      if (next === offset) {
        valid(shared === 0);
        restart++;
      }
    }
    valid(shared <= previous.length && shared + suffix <= MAX_KEY + 8);
    budget.decoded(shared);
    const key = Buffer.concat([previous.subarray(0, shared), stream.take(suffix)]);
    previous = key;
    yield { key, value: stream.take(size) };
  }
  valid(restart === count || (start === 0 && count === 1));
}

function visitBlock(data: Buffer, budget: Budget, visit: Visit) {
  for (const { key, value } of pairs(data, budget)) {
    const n = key.length - 8;
    valid(n >= 0);
    const tag = key.readBigUInt64LE(n);
    const kind = Number(tag & 255n);
    valid(kind === 1 || (kind === 0 && value.length === 0));
    visit(key.subarray(0, n), kind === 1 ? value : undefined, tag >> 8n);
  }
}

export function readTable(file: Buffer, budget: Budget, visit: Visit) {
  const end = file.length - FOOTER;
  valid(end >= 0 && file.readBigUInt64LE(file.length - 8) === MAGIC);
  const footer = new Bytes(file.subarray(end, file.length - 8));
  const meta = handle(footer);
  const index = handle(footer);
  const entries = block(file, index, end, budget);
  block(file, meta, index.offset, budget);
  let lower = 0;
  for (const { value } of pairs(entries, budget)) {
    const ref = handle(new Bytes(value));
    valid(ref.offset === lower);
    visitBlock(block(file, ref, meta.offset, budget), budget, visit);
    lower = ref.offset + ref.length + TRAILER;
  }
  valid(lower > 0);
}
