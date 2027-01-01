import { readFileSync } from 'node:fs';
import * as z from 'zod';

/** What `setup.ps1` wrote about the server of the runner. */
const ReportSchema = z.object({
  host: z.literal('127.0.0.1'),
  port: z.int(),
  user: z.string(),
  /** Path of the private key. */
  key: z.string(),
  shell: z.enum(['pwsh', 'powershell']),
  hostKey: z.string(),
});

export function windowsHost(): z.infer<typeof ReportSchema> {
  const path = process.env['KODA_SSH_WINDOWS'];
  if (!path) throw new Error('KODA_SSH_WINDOWS names no file: these tests run in `ssh-windows`');
  return ReportSchema.parse(JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, '')));
}
