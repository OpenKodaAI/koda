import type { ResolvedProcedureMeta } from '@koda/contracts/procedure-meta';
import type { Principal } from '@koda/contracts/principal';
import type { ProcedurePath } from '@koda/contracts/rpc';
import { canonicalJson, KodaError } from '../kernel';
import { authorizeCall, authorizeInput } from './access';
import { assertAccepting, type Lifecycle } from './lifecycle';
import type { DeviceCallGuard, RpcGuards } from './ports';

/**
 * A `remote-with-approval` call of a device waits here for the person (L01 §5.9, L24 §3.4). Minutes
 * can pass, so after a yes everything that let the call in is asked again: the device, its scopes,
 * the tag, the disk and the Core itself. The call then runs once, with the input the person saw.
 */
export async function askFirst(
  devices: DeviceCallGuard,
  { guards, lifecycle }: { guards: RpcGuards; lifecycle?: Lifecycle | undefined },
  call: {
    path: ProcedurePath;
    meta: ResolvedProcedureMeta;
    principal: Principal;
    input: unknown;
    signal: AbortSignal | undefined;
    readAgain(): Promise<unknown>;
  },
): Promise<void> {
  const { path, meta, principal, input, signal } = call;
  const inputText = canonicalJson(input);
  await devices.ask({ principal, path, input, inputText, sensitive: meta.sensitive, signal });
  if (signal?.aborted) throw new KodaError('remote.call_denied');
  if (lifecycle) assertAccepting(lifecycle, meta);
  if (meta.kind === 'command' && !meta.allowedAtCriticalDisk && guards.disk.state() === 'critical')
    throw new KodaError('db.readonly', { detail: 'critical disk' });
  const now = await call.readAgain();
  if (canonicalJson(now) !== inputText) throw new KodaError('remote.call_denied');
  authorizeCall(path, meta, principal, guards);
  await authorizeInput(path, meta, principal, now, guards);
}
