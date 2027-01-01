import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { utf8Boundary } from '../truncate/truncate';

/**
 * A job's output ring file (L08 §5.6): already-redacted bytes, at most 4 MB kept. Offsets are
 * absolute (bytes ever written); the file holds `[base, total)`. The file is compacted to the
 * last 4 MB once it reaches twice that, so a write never rewrites more than 8 MB.
 */

export const RING_BYTES = 4 * 1024 * 1024;

/** How often (bytes of output) a running job's `output_bytes` is written to its row (#22). */
export const PERSIST_EVERY_BYTES = 256 * 1024;

/** `<data>/jobs/<id>.log` for a well-formed job id, else `null` (adv-m3 tools #18). */
export function ringPathOf(dir: string, jobId: string): string | null {
  return /^shj_[0-9A-Za-z]{1,64}$/.test(jobId) ? join(dir, `${jobId}.log`) : null;
}

export interface RingRead {
  text: string;
  /** Absolute offset of the first byte returned (later than asked when it was dropped). */
  offset: number;
  nextOffset: number;
}

export class RingFile {
  private base: number;
  private total: number;

  constructor(
    readonly path: string,
    total = 0,
  ) {
    this.total = total;
    let size = 0;
    try {
      size = statSync(path).size;
    } catch {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, new Uint8Array(), { mode: 0o600 });
    }
    this.base = Math.max(0, total - size);
  }

  get bytes(): number {
    return this.total;
  }

  append(data: Uint8Array): void {
    if (data.length === 0) return;
    appendFileSync(this.path, data);
    this.total += data.length;
    if (this.total - this.base >= RING_BYTES * 2) {
      const all = readFileSync(this.path);
      const keep = all.subarray(all.length - RING_BYTES);
      // Start on a character boundary so the kept text decodes cleanly.
      let skip = 0;
      while (skip < keep.length && ((keep[skip] ?? 0) & 0xc0) === 0x80) skip += 1;
      writeFileSync(this.path, keep.subarray(skip));
      this.base = this.total - (keep.length - skip);
    }
  }

  read(after: number, limit: number): RingRead {
    const from = Math.max(after, this.base);
    if (from >= this.total) return { text: '', offset: from, nextOffset: this.total };
    const all = readFileSync(this.path);
    const slice = all.subarray(
      from - this.base,
      Math.min(all.length, from - this.base + limit + 3),
    );
    const end = from + limit >= this.total ? slice.length : utf8Boundary(slice, limit);
    return {
      text: new TextDecoder().decode(slice.subarray(0, end)),
      offset: from,
      nextOffset: from + end,
    };
  }
}
