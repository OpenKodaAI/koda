import { join } from 'node:path';
import { lstat, realpath } from 'node:fs/promises';
import type { ContextService } from '@koda/contracts/rpc/context-service';
import type { HostBridge } from '../ports';
import {
  CORE_TO_MAIN_CALLS,
  exactDropIdentity,
  MAIN_TO_CORE_CALLS,
  type MainCallParams,
  type MainCallResult,
  type ServiceCall,
} from '@koda/contracts/host-bridge';
import type { ArtifactsModule } from '../../artifacts';
import { KodaError } from '../../kernel';
import { inspectDrop, type PathGrants } from '../../secrets';
import type { UploadsModule } from '../../uploads';
import type { Core } from './types';

interface FileHostDeps {
  testCodeHome?: string | undefined;
  paths: Pick<PathGrants, 'grant' | 'revokeClient'>;
  allowed(path: string): boolean;
  resolveBlob: UploadsModule['resolve'];
  resolveFrame: ArtifactsModule['resolveFrame'];
  resolveMcp(input: MainCallParams<'frames.resolve'>): Promise<MainCallResult<'frames.resolve'>>;
}

function invalid(): never {
  throw new KodaError('path.grant_invalid');
}

function parse<T>(
  schema: { safeParse(value: unknown): { success: true; data: T } | { success: false } },
  params: unknown,
) {
  const result = schema.safeParse(params);
  if (!result.success) throw new KodaError('rpc.invalid_input');
  return result.data;
}

async function choose(host: HostBridge, kind: 'file' | 'directory', multiple: boolean) {
  if (kind === 'directory') {
    const { path } = parse(
      CORE_TO_MAIN_CALLS['os.pickFolder'].result,
      await host.call('os.pickFolder', {}),
    );
    return path ? [path] : [];
  }
  const { paths } = parse(
    CORE_TO_MAIN_CALLS['os.pickFiles'].result,
    await host.call('os.pickFiles', { multiple }),
  );
  if (paths.length > (multiple ? 200 : 1)) invalid();
  return paths;
}

async function selected(
  path: string,
  kind: 'file' | 'directory',
  allowed: FileHostDeps['allowed'],
) {
  const canonical = await realpath(path).catch(invalid);
  if (!allowed(canonical)) invalid();
  const stat = await lstat(canonical, { bigint: true }).catch(invalid);
  const target = await inspectDrop(canonical, exactDropIdentity(stat));
  if (target.kind !== kind) invalid();
  return target;
}

export function fileHost(deps: FileHostDeps) {
  const desktops = new Map<string, symbol>();
  const attachments = new Map<string, symbol>();
  const recordClient: Core['recordClient'] = (change, client) => {
    if (client.principal !== 'local-desktop') return;
    const active =
      client.kind === 'desktop'
        ? desktops
        : __KODA_TEST_HOOKS__ && deps.testCodeHome && client.kind === 'dev-attach'
          ? attachments
          : undefined;
    if (!active) return;
    deps.paths.revokeClient?.(client.clientId);
    if (change === 'connected') active.set(client.clientId, Symbol());
    else active.delete(client.clientId);
  };

  async function grant({ clientId, paths, identities }: MainCallParams<'paths.grant'>) {
    const port = desktops.get(clientId);
    if (!port || !identities) invalid();
    const targets = [];
    for (const [index, path] of paths.entries()) {
      const expected = identities[index];
      if (!expected || !deps.allowed(path)) invalid();
      targets.push(await inspectDrop(path, expected));
    }
    return { tokens: issue(clientId, port, targets) };
  }
  function issue(clientId: string, port: symbol, targets: Parameters<PathGrants['grant']>[0]) {
    if (desktops.get(clientId) !== port || !targets.every(({ path }) => deps.allowed(path)))
      invalid();
    return targets.length ? deps.paths.grant(targets, clientId) : [];
  }

  function picker(host: HostBridge | undefined, head: () => number): ContextService<'app'> {
    return {
      async pickGrants({ kind, multiple }, { principal, clientId }) {
        if (principal !== 'local-desktop') throw new KodaError('rpc.forbidden');
        if (__KODA_TEST_HOOKS__ && !host && deps.testCodeHome && kind === 'directory') {
          const socket = attachments.get(clientId);
          if (!socket) throw new KodaError('core.no_host');
          const path = join(await realpath(deps.testCodeHome).catch(invalid), 'contract-repo');
          const identity = exactDropIdentity(await lstat(path, { bigint: true }).catch(invalid));
          const target = await inspectDrop(path, identity);
          if (
            target.kind !== 'directory' ||
            socket !== attachments.get(clientId) ||
            !deps.allowed(path)
          )
            invalid();
          const grants = deps.paths.grant([target], clientId);
          return { value: { grants }, changeSeq: head() };
        }
        if (!host) throw new KodaError('core.no_host');
        const port = desktops.get(clientId);
        if (!port) invalid();
        const paths = await choose(host, kind, multiple ?? false);
        const targets = [];
        for (const path of paths) targets.push(await selected(path, kind, deps.allowed));
        const grants = issue(clientId, port, targets);
        return { value: { grants }, changeSeq: head() };
      },
    };
  }

  async function read<T>(clientId: string | undefined, load: () => Promise<T>) {
    if (!clientId) return null;
    const port = desktops.get(clientId);
    if (!port) return null;
    const result = await load();
    return desktops.get(clientId) === port ? result : null;
  }

  async function call(method: Exclude<ServiceCall, 'media.fetchImage'>, params: unknown) {
    switch (method) {
      case 'paths.grant':
        return grant(parse(MAIN_TO_CORE_CALLS[method].params, params));
      case 'blobs.resolve':
        return deps.resolveBlob(parse(MAIN_TO_CORE_CALLS[method].params, params));
      case 'frames.resolve': {
        const input = parse(MAIN_TO_CORE_CALLS[method].params, params);
        return read(input.clientId, () => deps.resolveMcp(input));
      }
      case 'artifacts.resolveFrame': {
        const input = parse(MAIN_TO_CORE_CALLS[method].params, params);
        return read(input.clientId, () => deps.resolveFrame(input));
      }
      default:
        throw new KodaError('rpc.not_found');
    }
  }

  return {
    call,
    picker,
    recordClient,
    clear: () => {
      desktops.clear();
      attachments.clear();
    },
  };
}
