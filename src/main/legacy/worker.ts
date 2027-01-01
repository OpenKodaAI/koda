import { workerData, parentPort } from 'node:worker_threads';
import { isAbsolute } from 'node:path';
import * as z from 'zod';
import { readLegacySnapshot } from './reader';

const profile = z.string().min(1).max(32767).refine(isAbsolute).safeParse(workerData);
parentPort?.postMessage(profile.success ? readLegacySnapshot(profile.data) : null);
