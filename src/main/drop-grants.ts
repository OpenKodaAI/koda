import type { IpcMainEvent } from 'electron';
import { lstat, realpath } from 'node:fs/promises';
import { isAbsolute, normalize } from 'node:path';
import { KodaError } from '@koda/contracts/errors';
import {
  exactDropIdentity,
  MAIN_TO_CORE_CALLS,
  type MainCallParams,
} from '@koda/contracts/host-bridge';

const schema = MAIN_TO_CORE_CALLS['paths.grant'];
type SendGrant = (request: MainCallParams<'paths.grant'>) => Promise<unknown>;

export async function handleDrop(
  event: IpcMainEvent,
  paths: unknown,
  client: () => string | undefined,
  send: SendGrant,
) {
  const [reply] = event.ports;
  if (!reply) return;
  try {
    const grants = await grantDrop(paths, client, send).catch(() => null);
    reply.postMessage(grants);
  } finally {
    reply.close();
  }
}

function invalid(): never {
  throw new KodaError('path.grant_invalid');
}

async function inspect(path: string) {
  if (!isAbsolute(path) || normalize(path) !== path) invalid();
  const before = await lstat(path, { bigint: true });
  if (!before.isDirectory() && !(before.isFile() && before.nlink === 1n)) invalid();
  if (!before.ino) invalid();
  // A folder on the way can be a link, as with the native picker. The grant is for the real name.
  const canonical = await realpath(path);
  const named = await lstat(canonical, { bigint: true });
  if (named.dev !== before.dev || named.ino !== before.ino) invalid();
  return { path: canonical, identity: exactDropIdentity(before) };
}

export async function grantDrop(input: unknown, client: () => string | undefined, send: SendGrant) {
  try {
    const clientId = client();
    const dropped = schema.params.shape.paths.parse(input);
    if (!clientId) invalid();
    const found = [];
    for (const path of dropped) found.push(await inspect(path));
    const paths = found.map(({ path }) => path);
    const identities = found.map(({ identity }) => identity);
    const request = schema.params.parse({ clientId, paths, identities });
    if (client() !== clientId) invalid();
    const { tokens } = schema.result.parse(await send(request));
    if (client() !== clientId || tokens.length !== paths.length) invalid();
    return tokens;
  } catch {
    return invalid();
  }
}
