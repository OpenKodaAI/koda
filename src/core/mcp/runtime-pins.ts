import * as z from 'zod';
import { KodaError } from '@koda/contracts/errors';
import { McpRuntimeKindSchema } from '@koda/contracts/entities/mcp';
import { Sha256Schema } from '@koda/contracts/entities/uploads';
import manifest from '../../../resources/managed-runtimes.json';

const maxArchiveBytes = 256 * 1024 * 1024;
const pin = z.strictObject({
  kind: McpRuntimeKindSchema,
  os: z.enum(['darwin', 'win32', 'linux', 'linux-musl']),
  arch: z.enum(['arm64', 'x64']),
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  bytes: z.int().positive().max(maxArchiveBytes),
  sha256: Sha256Schema,
  url: z.url({ protocol: /^https$/ }),
  mirrorUrl: z.url({ protocol: /^https$/ }).optional(),
  compatibility: z.literal('macos-13.0-13.4').optional(),
});
export type ManagedRuntimePin = z.infer<typeof pin>;
export interface RuntimeTarget {
  os: ManagedRuntimePin['os'];
  arch: ManagedRuntimePin['arch'];
  /** Product version, not the Darwin kernel release. */
  macOSVersion?: string | undefined;
}
export const managedRuntimePins = z.array(pin).parse(manifest);

function needsCompatibility({ os, macOSVersion }: RuntimeTarget) {
  if (os !== 'darwin') return false;
  const parts = /^(\d+)\.(\d+)(?:\.\d+)*$/.exec(macOSVersion ?? '');
  if (!parts || Number(parts[1]) < 13) throw new KodaError('mcp.runtime_missing');
  return parts[1] === '13' && Number(parts[2]) < 5;
}
export function managedRuntimePin(
  kind: ManagedRuntimePin['kind'],
  target: RuntimeTarget,
): ManagedRuntimePin {
  const legacy = kind === 'node' && needsCompatibility(target);
  const matches = managedRuntimePins.filter(
    (row) =>
      row.os === target.os &&
      row.arch === target.arch &&
      row.kind === kind &&
      Boolean(row.compatibility) === legacy,
  );
  const selected = matches[0];
  if (!selected || matches.length !== 1) throw new KodaError('mcp.runtime_missing');
  return selected;
}
