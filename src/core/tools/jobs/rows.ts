import * as z from 'zod';
import { ShellJobStatusSchema, type ShellJobView } from '@koda/contracts/entities/tool';
import { scopedTopic, toStoredTopic } from '@koda/contracts/topics';
import type { Db } from '../../db';

/** `shell_jobs` rows (L08 §2.3) and their wire view. */

export const JobRowSchema = z.object({
  id: z.string(),
  session_id: z.string(),
  step_id: z.string(),
  command: z.string(),
  cwd: z.string(),
  pid: z.number().nullable(),
  pty: z.number(),
  untrusted: z.number(),
  status: ShellJobStatusSchema,
  exit_code: z.number().nullable(),
  started_at: z.number(),
  ended_at: z.number().nullable(),
  expires_at: z.number(),
  output_path: z.string(),
  output_bytes: z.number(),
});
export type JobRow = z.infer<typeof JobRowSchema>;

export const jobTopic = (sessionId: string) => scopedTopic('jobs', sessionId);

/** The change-feed row of `jobs:<ses_id>` (stored as topic `jobs`, entity = the session). */
export const jobChange = (sessionId: string) => ({
  ...toStoredTopic(jobTopic(sessionId)),
  op: 'upsert' as const,
});

export function readJobRow(db: Db, jobId: string): JobRow | undefined {
  const raw: unknown = db.conn.prepare('select * from shell_jobs where id = ?').get(jobId);
  return raw === undefined ? undefined : JobRowSchema.parse(raw);
}

export function readJobRows(db: Db, sessionId: string): JobRow[] {
  return z
    .array(JobRowSchema)
    .parse(
      db.conn
        .prepare('select * from shell_jobs where session_id = ? order by started_at desc, id')
        .all(sessionId),
    );
}

export function jobView(row: JobRow, liveBytes?: number): ShellJobView {
  const iso = (ms: number) => new Date(ms).toISOString();
  return {
    id: row.id as ShellJobView['id'],
    sessionId: row.session_id as ShellJobView['sessionId'],
    stepId: row.step_id as ShellJobView['stepId'],
    command: row.command.slice(0, 4096),
    cwd: row.cwd.slice(0, 4096),
    status: row.status,
    exitCode: row.exit_code,
    startedAt: iso(row.started_at),
    endedAt: row.ended_at === null ? null : iso(row.ended_at),
    expiresAt: iso(row.expires_at),
    outputBytes: liveBytes ?? row.output_bytes,
  };
}
