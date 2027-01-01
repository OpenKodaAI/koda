import { readdirSync } from 'node:fs';
import { readFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import * as z from 'zod';
import { AppVersionSchema } from '@koda/contracts/entities/release';
import { writePrivate } from '../crash/files';
import type { Channel } from './names';
import { compareVersions } from './version';

const Seq = z.int().min(0).max(999_999_999_999);
const MemorySchema = z.object({
  format: z.literal(1),
  /** The highest `feedSeq` that was accepted, for each channel. */
  feedSeq: z.object({ stable: Seq.optional(), beta: Seq.optional() }),
  /** The version from which somebody went back (L29 §5.5). */
  rolledBackFrom: AppVersionSchema.optional(),
});
type Memory = z.infer<typeof MemorySchema>;

export interface UpdateMemory {
  highest(channel: Channel): number;
  accepted(channel: Channel, feedSeq: number): Promise<void>;
  readonly rolledBackFrom: string | undefined;
  /** Throws when it cannot be written. */
  setRolledBack(version: string | undefined): Promise<void>;
}

/** The version of the newest `rolled-back-<version>-<time>.db`, which the Core kept (L02 §5.8). */
function keptVersion(dataDir: string): string | undefined {
  try {
    return readdirSync(join(dataDir, 'backups'))
      .flatMap((name) => {
        const [, version, at] = /^rolled-back-(.+)-(\d{8}T\d{9}Z)\.db$/.exec(name) ?? [];
        return version && at && AppVersionSchema.safeParse(version).success
          ? [{ version, at }]
          : [];
      })
      .sort((a, b) => (a.at < b.at ? 1 : -1))[0]?.version;
  } catch {
    return undefined;
  }
}

/**
 * `userData/update-state.json` (L01 §3.6), outside the database so that a restore keeps it.
 *
 * A file that cannot be read is put aside and never counts as "nothing was seen" (R5455). The build
 * itself is the floor of its channel: the current feed of that channel was signed after this build
 * was made. And the version from which somebody went back is in the name of the database that was kept.
 */
export async function openMemory(options: {
  dataDir: string;
  appVersion: string;
  build: { channel: Channel; buildDate: string };
  log(message: string): void;
}): Promise<UpdateMemory> {
  const { dataDir, build, log } = options;
  const file = join(dataDir, 'update-state.json');
  let memory: Memory = { format: 1, feedSeq: {} };
  try {
    memory = MemorySchema.parse(JSON.parse(await readFile(file, 'utf8')));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      log('update-state.json cannot be read; starting from the date of this build');
      await rename(file, `${file}.broken`).catch(() => undefined);
      const kept = keptVersion(dataDir);
      if (kept) memory.rolledBackFrom = kept;
    }
  }
  // Somebody installed a newer one. While the version that is left still runs, the marker stays: the
  // person has the steps in front of them, and the earlier version reads it next.
  if (memory.rolledBackFrom && compareVersions(options.appVersion, memory.rolledBackFrom) > 0)
    delete memory.rolledBackFrom;
  const floor = Math.floor(Date.parse(build.buildDate) / 1_000);

  // One at a time: both write to the same temporary file.
  let last: Promise<void> = Promise.resolve();
  const save = () => {
    const text = JSON.stringify(memory);
    last = last.catch(() => undefined).then(() => writePrivate(file, text));
    return last;
  };
  return {
    highest: (channel) =>
      Math.max(memory.feedSeq[channel] ?? 0, channel === build.channel ? floor : 0),
    async accepted(channel, feedSeq) {
      if (feedSeq <= (memory.feedSeq[channel] ?? 0)) return;
      memory.feedSeq[channel] = feedSeq;
      // It still counts until Koda ends.
      await save().catch(() => log('update-state.json was not written'));
    },
    get rolledBackFrom() {
      return memory.rolledBackFrom;
    },
    async setRolledBack(version) {
      if (version === memory.rolledBackFrom) return;
      const before = memory.rolledBackFrom;
      if (version) memory.rolledBackFrom = version;
      else delete memory.rolledBackFrom;
      try {
        await save();
      } catch (error) {
        if (before) memory.rolledBackFrom = before;
        else delete memory.rolledBackFrom;
        throw error;
      }
    },
  };
}
