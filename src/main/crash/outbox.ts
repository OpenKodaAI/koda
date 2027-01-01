import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { readPlain, timeOf, writePrivate } from './files';

export const OUTBOX_MAX_FILES = 50;
export const REPORT_MAX_AGE_MS = 30 * 86_400_000;
const ENVELOPE_MAX_BYTES = 65_536;
const NAME = /^([0-9A-HJKMNP-TV-Z]{26})\.json$/;

/**
 * The reports that wait (L29 §2). The Core puts its own there too, so the folder is read each time.
 * What the builder did not write has another form and is never sent.
 */
export interface Outbox {
  /** The ids, the oldest first. A report that is over is deleted on the way. */
  list(now: number): Promise<string[]>;
  /** False: the box is full. The first reports of a loop say what the later ones would. */
  add(id: string, envelope: string, now: number): Promise<boolean>;
  read(id: string): Promise<string | undefined>;
  remove(id: string): Promise<void>;
  /** Everything in the folder, also what is half written. */
  clear(): Promise<void>;
}

function isEnvelope(text: string): boolean {
  const lines = text.split('\n');
  const [head, item, event, end] = lines;
  if (lines.length !== 4 || !head || !item || !event || end !== '') return false;
  try {
    const { event_id: id, ...rest } = JSON.parse(head) as Record<string, unknown>;
    const { type, length } = JSON.parse(item) as Record<string, unknown>;
    const inside = JSON.parse(event) as Record<string, unknown>;
    const plain = Object.keys(rest).length === 0 && type === 'event' && length === event.length;
    return plain && typeof id === 'string' && inside['event_id'] === id;
  } catch {
    return false;
  }
}

export function createOutbox(dir: string): Outbox {
  const fileOf = (id: string) => join(dir, `${id}.json`);
  const remove = (id: string) => rm(fileOf(id), { force: true });

  async function list(now: number): Promise<string[]> {
    const names = await readdir(dir).catch(() => []);
    const ids = names.flatMap((name) => NAME.exec(name)?.[1] ?? []).sort();
    const old = ids.filter((id) => timeOf(id) < now - REPORT_MAX_AGE_MS);
    await Promise.all(old.map(remove));
    return ids.filter((id) => !old.includes(id));
  }
  return {
    list,
    remove,
    async add(id, envelope, now) {
      if ((await list(now)).length >= OUTBOX_MAX_FILES) return false;
      await writePrivate(fileOf(id), envelope);
      return true;
    },
    async read(id) {
      const text = (await readPlain(fileOf(id), ENVELOPE_MAX_BYTES))?.toString('utf8');
      if (text !== undefined && isEnvelope(text)) return text;
      await remove(id);
      return undefined;
    },
    clear: () => rm(dir, { recursive: true, force: true }),
  };
}
