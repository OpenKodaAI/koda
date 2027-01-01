import * as z from 'zod';
import type { StreamDefinition } from '../db';

const PAGE = 100;

/** Every passage that a new space has to embed, in pages from one snapshot (L11 §5.9). */
export const passagesRead: StreamDefinition<Record<string, never>, string[]> = {
  name: 'memory.passages',
  input: z.strictObject({}),
  *pages({ conn, check }) {
    const rows = conn
      .prepare<[], string>(
        `SELECT heading_path||char(10)||text FROM knowledge_chunks
    UNION ALL SELECT title||char(10)||content FROM memories WHERE status='active'`,
      )
      .pluck()
      .iterate();
    let page: string[] = [];
    for (const text of rows) {
      page.push(text);
      if (page.length < PAGE) continue;
      yield page;
      page = [];
      check();
    }
    if (page.length) yield page;
  },
};

export const MEMORY_READS = [passagesRead];
