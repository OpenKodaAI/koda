/** The size budget of L29 §5.1: 200 MB for each file that somebody downloads. */
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { PackedFile } from './prune.ts';

/** In the unit that a download page shows. */
export const MOST_BYTES = 200_000_000;
const INSTALLERS = /\.(?:dmg|zip|exe|AppImage|deb)$/;

export function installers(folder: string): PackedFile[] {
  if (!existsSync(folder)) return [];
  return readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isFile() && INSTALLERS.test(entry.name))
    .map(({ name }) => ({ path: name, size: statSync(join(folder, name)).size }));
}

/** No file at all is a problem too: a gate that found nothing measured nothing. */
export function sizeProblems(files: readonly PackedFile[]): string[] {
  if (files.length === 0) return ['There is no installer to measure'];
  return files
    .filter(({ size }) => size > MOST_BYTES)
    .map(({ path, size }) => `${path}: ${megabytes(size)} of at most ${megabytes(MOST_BYTES)}`);
}

export const megabytes = (bytes: number): string => `${(bytes / 1e6).toFixed(1)} MB`;
