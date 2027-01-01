import * as z from 'zod';

export const WaveformSchema = z.array(z.number().min(0).max(1)).length(64);
