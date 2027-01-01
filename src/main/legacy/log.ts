import { type Budget, Bytes, MAX_KEY, MAX_SEQUENCE, valid, verifyCrc, type Visit } from './bytes';

const BLOCK = 32 * 1024;
const HEADER = 7;

function* fragments(data: Buffer) {
  for (let pos = 0; pos < data.length; pos += BLOCK) {
    const block = new Bytes(data.subarray(pos, pos + BLOCK));
    while (block.remaining >= HEADER) {
      const checksum = block.uint();
      const length = block.take(2).readUInt16LE();
      const part = block.take(length + 1);
      verifyCrc(checksum, part);
      yield { type: part.readUInt8(), bytes: part.subarray(1) };
    }
    // The only legal gap is a zero trailer at a 32 KiB boundary.
    valid(
      block.remaining === 0 ||
        (block.data.length === BLOCK && block.take(block.remaining).every((x) => x === 0)),
    );
  }
}

export function* records(data: Buffer, budget: Budget) {
  let open: Buffer[] | undefined;
  for (const { type, bytes } of fragments(data)) {
    budget.entry();
    if (type === 1 || type === 2) {
      valid(!open);
      if (type === 1) yield new Bytes(bytes);
      else open = [bytes];
    } else {
      valid(open && (type === 3 || type === 4));
      open.push(bytes);
      if (type === 4) {
        yield new Bytes(Buffer.concat(open));
        open = undefined;
      }
    }
  }
  valid(!open);
}

export function replay(data: Buffer, budget: Budget, visit: Visit) {
  for (const batch of records(data, budget)) {
    let seq = batch.uint64();
    const count = batch.uint();
    valid(seq + BigInt(count) <= MAX_SEQUENCE + 1n);
    for (let i = 0; i < count; i++) {
      budget.entry();
      const kind = batch.byte();
      valid(kind === 1 || kind === 0);
      const key = batch.field();
      valid(key.length <= MAX_KEY);
      visit(key, kind === 1 ? batch.field() : undefined, seq++);
    }
    valid(batch.remaining === 0);
  }
}

export interface Version {
  log?: number;
  previous?: number;
  last?: number;
  next?: number;
  tables: Map<number, number>;
}

function applyTag(edit: Bytes, version: Version) {
  switch (edit.integer()) {
    case 1:
      valid(edit.field().equals(Buffer.from('leveldb.BytewiseComparator')));
      break;
    case 2:
      version.log = edit.integer();
      break;
    case 3:
      version.next = edit.integer();
      break;
    case 4:
      version.last = edit.integer();
      break;
    case 5:
      valid(edit.integer() < 7);
      edit.field();
      break;
    case 6:
      valid(edit.integer() < 7);
      version.tables.delete(edit.integer());
      break;
    case 7: {
      valid(edit.integer() < 7);
      const number = edit.integer(),
        size = edit.integer();
      version.tables.set(number, size);
      valid(edit.field().length >= 8 && edit.field().length >= 8);
      break;
    }
    case 9:
      version.previous = edit.integer();
      break;
    default:
      throw new RangeError('unknown manifest tag');
  }
}

export function manifest(data: Buffer, budget: Budget) {
  const version: Version = { tables: new Map() };
  for (const edit of records(data, budget)) {
    while (edit.remaining) {
      budget.entry();
      applyTag(edit, version);
    }
  }
  valid(
    version.log !== undefined &&
      version.next !== undefined &&
      version.last !== undefined &&
      version.log < version.next,
  );
  return { ...version, log: version.log };
}
