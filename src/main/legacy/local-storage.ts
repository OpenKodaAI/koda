import type { BridgeResult } from '@koda/contracts/host-bridge';
import { valid } from './bytes';

type Field = 'preferences' | 'settings';
type Choice = { seq: bigint; value?: Buffer };
interface Area {
  cleared?: Choice;
  preferences?: Choice;
  settings?: Choice;
}

const version = Buffer.from('VERSION');
const meta = Buffer.from('META:');
const decoder = new TextDecoder('utf-16le', { fatal: true, ignoreBOM: true });
const validOrigins = /^(?:file:\/\/|http:\/\/localhost(?::([1-9]\d{0,4}))?)$/;

function originOf(bytes: Buffer) {
  if (bytes.length > 64) return;
  const origin = bytes.toString('latin1');
  const match = validOrigins.exec(origin);
  if (match && (!match[1] || Number(match[1]) <= 65535)) return origin;
}

function decode(bytes: Buffer) {
  const data = bytes.subarray(1);
  if (bytes[0] === 1) return data.toString('latin1');
  valid(bytes[0] === 0 && data.length % 2 === 0);
  return decoder.decode(data);
}

function identify(key: Buffer) {
  const pos = key.indexOf(0, 1);
  if (key[0] !== 95 || pos < 0) return;
  const origin = originOf(key.subarray(1, pos));
  if (!origin || key.length - pos > 40) return;
  const name = decode(key.subarray(pos + 1));
  if (name === 'koda.preferences' || name === 'koda.settings') {
    const field: Field = name === 'koda.preferences' ? 'preferences' : 'settings';
    return { origin, field };
  }
}

function select(area: Area, origin: string) {
  const threshold = area.cleared?.seq ?? -1n;
  const data: NonNullable<BridgeResult<'legacy.readUiSettings'>> = { origin };
  let latest = -1n;
  for (const field of ['preferences', 'settings'] as const) {
    const row = area[field];
    if (!row?.value || row.seq <= threshold) continue;
    valid(row.value.length <= 2 * 1_048_576 + 1);
    const value = decode(row.value);
    valid(value.length <= 1_048_576);
    data[field] = value;
    if (row.seq > latest) latest = row.seq;
  }
  return { latest, data };
}

export class StorageSnapshot {
  private schema?: Choice;
  private areas = new Map<string, Area>();

  private update(origin: string, field: keyof Area, row: Choice) {
    const area = this.areas.get(origin) ?? {};
    if (!area[field] || area[field].seq < row.seq) area[field] = row;
    this.areas.set(origin, area);
  }

  readonly visit = (key: Buffer, value: Buffer | undefined, seq: bigint) => {
    if (key.equals(version)) {
      if (!this.schema || seq > this.schema.seq) this.schema = { value, seq };
      return;
    }
    if (key.subarray(0, meta.length).equals(meta)) {
      const origin = originOf(key.subarray(meta.length));
      if (origin && value === undefined) this.update(origin, 'cleared', { seq });
      return;
    }
    const id = identify(key);
    if (id) this.update(id.origin, id.field, { value, seq });
  };

  result(): BridgeResult<'legacy.readUiSettings'> {
    valid(this.schema?.value?.equals(Buffer.from('1')));
    let latest = -1n;
    let found: BridgeResult<'legacy.readUiSettings'> = null;
    for (const [origin, area] of this.areas) {
      const choice = select(area, origin);
      if (choice.latest > latest) {
        found = choice.data;
        latest = choice.latest;
      }
    }
    return found;
  }
}
