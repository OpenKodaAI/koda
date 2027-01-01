/** What a package carries besides the app: the helpers of L29 §5.2 and the app of the phone. */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, join } from 'node:path';
import {
  packageParts,
  type MissingPart,
  type PackagePart,
} from '../../src/contracts/build-manifest.ts';
import { HostTargetSchema, type HostHelpers } from '../../src/contracts/host-builds.ts';
import type { Target } from './binaries.ts';
import { KNOWN_GAPS } from './gaps.ts';

/** The fields of `hostHelpers`, by the name of the program. */
const HELPERS = {
  'koda-hook': 'kodaHook',
  'koda-git-credential': 'gitCredentialHelper',
  'koda-desk': 'kodaDesk',
  'koda-winsup': 'kodaWinsup',
  'koda-netbridge': 'kodaNetbridge',
} as const;
/** The app starts these itself (ADR 0167, R4646). */
const OWN = /\/(?:koda-hook(?:\.exe)?|koda-git-credential\.exe)$/;

export interface Part {
  part: PackagePart;
  /** The file in `out/`. */
  from: string;
  /** Paths under `resources/` of the app. */
  to: string[];
}

export function partsOf(target: Target, out: string): Part[] {
  const own = `host-helpers/${target.platform}-${target.arch}/`;
  const here = `helpers/${target.platform}-${target.arch}/`;
  return packageParts(target.platform).map((part) => ({
    part,
    from: join(out, part.replace(/^host-helpers\//, 'helpers/').replace(/^addons\//, here)),
    to: [part, ...(part.startsWith(own) && OWN.test(part) ? [`helpers/${basename(part)}`] : [])],
  }));
}

/**
 * The parts that are not there, with the reason why that is allowed. Any other one stops the build,
 * unless a developer packs on their own computer and says so (`KODA_PACKAGE_WITHOUT=all`).
 */
export function missingParts(
  parts: readonly Part[],
  without: string | undefined,
  gaps = KNOWN_GAPS,
): MissingPart[] {
  const there = ({ from }: Part) => statSync(from, { throwIfNoEntry: false })?.isFile() === true;
  const stale = parts.filter((part) => there(part) && gaps[part.part]).map(({ part }) => part);
  if (stale.length > 0)
    throw new Error(
      `Take these out of scripts/package/gaps.ts, they are built: ${stale.join(', ')}`,
    );
  const missing = parts
    .filter((part) => !there(part))
    .map(({ part }) => ({
      part,
      reason: gaps[part] ?? (without === 'all' ? ('developer_build' as const) : undefined),
    }));
  const refused = missing.filter(({ reason }) => reason === undefined).map(({ part }) => part);
  if (refused.length > 0) throw new Error(`The package is missing ${refused.join(', ')}`);
  return missing.flatMap(({ part, reason }) => (reason ? [{ part, reason }] : []));
}

/** Size and hash of every helper that a host can get. Without `koda-hook` a target has none. */
export function pinsOf(parts: readonly Part[]): HostHelpers {
  const found = new Map<string, Record<string, ReturnType<typeof pin>>>();
  for (const { part, from } of parts) {
    const [, target, program] = /^host-helpers\/([^/]+)\/([^/.]+)/.exec(part) ?? [];
    if (!target || !program || !existsSync(from)) continue;
    const helper = HELPERS[program as keyof typeof HELPERS];
    found.set(target, { ...found.get(target), [helper]: pin(from) });
  }
  const pins: HostHelpers = {};
  for (const [target, { kodaHook, ...others }] of found)
    if (kodaHook) pins[HostTargetSchema.parse(target)] = { kodaHook, ...others };
  return pins;
}

function pin(file: string) {
  const data = readFileSync(file);
  return { size: data.length, sha256: createHash('sha256').update(data).digest('hex') };
}
