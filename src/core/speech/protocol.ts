import * as z from 'zod';
import { SPEECH_FILES } from './model';

/** Between `engine.ts` and its worker. Both ends parse. */
export const RATE = 16_000;
/** Ten minutes of 16-bit samples, and the header of the file. */
export const MAX_WAV_BYTES = 10 * 60 * RATE * 2 + 1024;

export const Job = z.strictObject({
  wav: z.instanceof(Uint8Array).refine((v) => v.byteLength > 44 && v.byteLength <= MAX_WAV_BYTES),
  language: z
    .string()
    .regex(/^[a-z]{2}$/)
    .optional(),
});
export type Job = z.output<typeof Job>;
export const Answer = z.union([
  z.strictObject({ text: z.string().max(65_536) }),
  z.strictObject({ failed: z.enum(['damaged', 'broken']) }),
]);
export const WorkerOptions = z.strictObject({ cacheDir: z.string().min(1) });
export { SPEECH_FILES };
