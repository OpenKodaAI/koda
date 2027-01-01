import { isAbsolute, join } from 'node:path';
import { mkdir, realpath } from 'node:fs/promises';
import { mcpEditBase } from '@koda/contracts/mcp-settings';
import { McpDraftSchema, McpPatchSchema, type McpServerDraft } from '@koda/contracts/entities/mcp';
import { sha256Hex } from '../../workspace';
import { discard, type createInstallations } from './installation';
import { KodaError } from '../../kernel';
import { prepareFields, type ImportedValues } from './fields';
import { type Pins, type Server, serverRecord } from './records';
import { binaryPins, invalid, normalizeLaunch, resolveBinary } from './review';
import type { McpLauncherDeps } from './ports';
import type { RuntimeManager } from './runtime';
import { resolveImage, installPackage } from './packages';
import { sensitive, privateArg } from './privacy';
import type { Config } from './fields';
import { masked } from './views';
import { failed, type Package } from './package-pin';

export interface Deps extends McpLauncherDeps {
  catalogueIntegrity?: string | undefined;
  runtime: RuntimeManager;
  installations: ReturnType<typeof createInstallations>;
}
export function sandboxAvailable(d: McpLauncherDeps, sandbox?: boolean) {
  if (sandbox && d.sandbox.status() !== 'active')
    throw new KodaError('mcp.sandbox_unavailable', {
      params: { reason: d.sandbox.reason() ?? 'no_os_sandbox' },
    });
}
export function patchDraft(row: Server, patch: unknown) {
  const changes = McpPatchSchema.parse(patch);
  const {
    secretUrl: _url,
    secretArgs,
    missingArgs: _missingArgs,
    missingUrl: _missingUrl,
    args,
    headers,
    env,
    url: _masked,
    ...config
  } = mcpEditBase(masked(row), changes.transport);
  const hostId = changes.hostId === null ? undefined : (changes.hostId ?? config.hostId);
  // A folder is one of the computer that it was chosen on.
  const cwd = hostId === config.hostId ? config.cwd : undefined;
  return McpDraftSchema.parse({
    ...config,
    args: args.map((a, i) => (secretArgs.includes(i) ? { secret: true } : a)),
    headers: headers.map(({ name }) => ({ name })),
    env: env.map(({ key }) => ({ key })),
    ...changes,
    hostId,
    cwd: changes.cwd === null ? undefined : (changes.cwd ?? cwd),
  });
}
export function onHost(d: Deps) {
  if (!d.host) throw new KodaError('mcp.host_kind_unsupported');
  return d.host;
}
interface Review {
  pins: Pins;
  preview?: Preview;
}
async function reviewLaunch(
  d: Deps,
  draft: McpServerDraft,
  id: string,
  signal: AbortSignal,
  prior?: Server,
  values?: ImportedValues,
): Promise<Review> {
  const pins: Pins = { files: [] };
  if (draft.transport !== 'stdio') return { pins };
  if (!draft.launch || draft.url || draft.urlFormId || draft.headers?.length) invalid();
  const { launch, args } = normalizeLaunch(draft.launch, draft.args ?? []);
  draft.launch = launch;
  draft.args = args;
  if (draft.hostId) {
    const remote = await onHost(d).review(
      {
        ...draft,
        env: (draft.env ?? []).map(({ key }) => ({ key })),
        args: args.map((arg, i) =>
          values?.secretArgs?.includes(i) || privateArg(args, i, d.redactor)
            ? { secret: true }
            : arg,
        ),
      },
      id,
      signal,
      // A server that moves to another host is a new one there.
      prior?.config.hostId === draft.hostId
        ? { launch: prior?.config.launch, pins: prior?.pins ?? { files: [] } }
        : undefined,
    );
    draft.launch = remote.launch;
    draft.args = [...(remote.before ?? []), ...args];
    if (remote.cwd !== undefined) draft.cwd = remote.cwd;
    return { pins: remote.pins, ...(remote.preview ? { preview: remote.preview } : {}) };
  }
  return reviewLocal(d, draft, id, signal, prior?.config.hostId ? undefined : prior);
}
async function reviewLocal(
  d: Deps,
  draft: McpServerDraft,
  id: string,
  signal: AbortSignal,
  prior?: Server,
): Promise<Review> {
  const launch = draft.launch ?? invalid();
  sandboxAvailable(d, draft.sandbox);
  if (draft.cwd) {
    if (!isAbsolute(draft.cwd)) invalid();
    draft.cwd = await realpath(draft.cwd);
  }
  if (launch.kind === 'binary') {
    const binary = await resolveBinary(launch.command, draft.args ?? [], d.env.PATH ?? '');
    draft.launch = { kind: 'binary', command: binary.command };
    draft.args = binary.args;
    return { pins: { files: [] } };
  }
  if (prior && JSON.stringify(launch) === JSON.stringify(prior.config.launch))
    return { pins: prior.pins };
  if (launch.kind === 'oci') {
    const image = await resolveImage(d, launch, signal);
    draft.launch = image;
    return { pins: { files: [], integrity: image.digest } };
  }
  const preview = await installPackage(d, launch, id, signal, Boolean(draft.runInstallScripts));
  draft.launch = preview.launch;
  return {
    preview,
    pins: {
      files: [],
      integrity: preview.integrity,
      lockHash: preview.lockHash,
      lockedDependencies: preview.lockedDependencies,
    },
  };
}
async function localPins(d: Deps, c: Config, data: string, fallback: Pins) {
  if (c.launch?.kind === 'binary' && !c.hostId) {
    const pins = await binaryPins(
      c.launch.command,
      c.args.map((a) => (typeof a === 'string' ? a : { secret: true })),
      c.cwd ?? data,
    );
    if (
      sensitive(c.launch.command, d.redactor) ||
      pins.files.some((f) => sensitive(f.path, d.redactor))
    )
      invalid();
    return pins;
  }
  return fallback;
}
function importedValues(input: McpServerDraft, reviewed: McpServerDraft, values?: ImportedValues) {
  if (
    input.launch?.kind !== 'binary' ||
    reviewed.launch?.kind !== 'binary' ||
    !values?.secretArgs?.length
  )
    return values;
  // Resolving an npm shim prepends its script to the selected import arguments.
  const prefix = (reviewed.args?.length ?? 0) - (input.args?.length ?? 0);
  if (prefix <= 0) return values;
  return { ...values, secretArgs: values.secretArgs.map((i) => i + prefix) };
}
export async function prepare(
  d: Deps,
  input: McpServerDraft,
  signal: AbortSignal,
  options: { prior?: Server; values?: ImportedValues; source?: string; test?: boolean } = {},
) {
  const prior = options.prior;
  const id = prior?.id ?? d.ids.next('mcp');
  const draft = McpDraftSchema.parse(input);
  const data = join(d.root, 'data', id);
  const review = await reviewLaunch(d, draft, id, signal, prior, options.values);
  const preview = review.preview;

  try {
    const previous = prior?.config.transport === draft.transport ? prior.config : undefined;
    const fields = await prepareFields(
      d,
      draft,
      importedValues(input, draft, options.values),
      previous,
    );
    const c = fields.config;
    const pins: Pins = await localPins(d, c, data, review.pins);
    if (preview && !options.test) pins.lockId = await d.locks.put(preview.lock, id);
    const origins = prior?.config.url === c.url ? prior?.origins : undefined;
    const row = serverRecord(id, fields, pins, origins, options.source ?? prior?.source);
    if (prior) row.origin = prior.origin;
    return { row, preview };
  } catch (e) {
    await discard(preview);
    throw e;
  }
}
export type Preview = Awaited<ReturnType<typeof installPackage>> & {
  /** Of an installation on a host. */
  there?: { fingerprint(): Promise<string>; remove(): Promise<void> };
};
export async function replay(
  d: Deps,
  row: Server,
  pkg: Package,
  signal: AbortSignal,
  preview?: Preview,
) {
  if (preview && !row.config.runInstallScripts) return preview;
  const { lockId, lockHash, integrity } = row.pins;
  if (!lockHash || !integrity) failed();
  const lock = preview?.lock ?? (lockId ? await d.locks.get(lockId) : failed());
  if (sha256Hex(lock) !== lockHash) failed();
  if (!preview) {
    const hit = await d.installations.get(row.id, lockHash);
    if (hit) return hit;
  }
  const use = [pkg, row.id, signal, row.config.runInstallScripts] as const;
  const pinned = { lock, lockHash, integrity };
  const { hostId } = row.config;
  const installed = hostId
    ? await onHost(d).install(hostId, ...use, pinned)
    : await installPackage(d, ...use, pinned);
  if (!preview) await d.installations.remember(row.id, installed);
  return installed;
}
export async function ownDirectory(path: string) {
  await mkdir(path, { mode: 0o700, recursive: true });
  if ((await realpath(path)) !== path) invalid();
  return path;
}
