import type { MockState } from '../state';
import type { MockContext } from '../handlers/types';
import type { KodaErrorCode } from '@koda/contracts/errors';
import { fail } from '../kernel';

// The browser never deserializes an arbitrary selected archive. Only the local
// simulator that created a virtual export can resolve its opaque handle.
export class MockPackages<T> {
  private readonly snapshots = new Map<string, T>();
  publish(state: MockState, name: string, data: T) {
    const handle = state.kernel.newId('pkg');
    this.snapshots.set(handle, structuredClone(data));
    state.files.offer({ name, bytes: new TextEncoder().encode(handle) });
    return resultPath(name);
  }
  read({ state, clientId }: MockContext, grant: string, code: KodaErrorCode = 'import.invalid'): T {
    const selection = state.files.take(grant, clientId);
    if ('files' in selection || selection.bytes.length !== 30) fail(code);
    const snapshot = this.snapshots.get(new TextDecoder().decode(selection.bytes));
    if (!snapshot) fail(code);
    return structuredClone(snapshot);
  }
}
function resultPath(name: string) {
  return { path: '/mock/exports/' + name };
}

type Stage<T> = { client: string; expires: number; data: T };
export class MockStages<T> {
  readonly rows = new Map<string, Stage<T>>();
  add({ clientId, kernel }: MockContext, data: T, ttl = 3_600_000) {
    const id = kernel.newId('imp');
    this.rows.set(id, { client: clientId, expires: kernel.now() + ttl, data });
    return id;
  }
  get({ clientId, kernel }: MockContext, id: string): T {
    const stage = this.rows.get(id);
    if (!stage || stage.expires <= kernel.now() || stage.client !== clientId)
      fail('import.expired');
    return stage.data;
  }
}
