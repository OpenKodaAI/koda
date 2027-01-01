import { assertCanaryFreeSync } from '../../canaries';
import { localMcpVendor } from './vendor';

export async function clientVendor() {
  const vendor = await localMcpVendor();
  const requests: { resource: string | null; scope: string[] }[] = [];
  const missingState: number[] = [];
  const connections = {
    ...vendor.connections,
    async listen(input: Parameters<typeof vendor.connections.listen>[0]) {
      const callback = await vendor.connections.listen(input);
      const response = await fetch(callback.uri + '?code=missing-state', { redirect: 'error' });
      await response.body?.cancel();
      missingState.push(response.status);
      return callback;
    },
    async openExternal(raw: string, source: 'server') {
      const p = new URL(raw).searchParams;
      requests.push({ resource: p.get('resource'), scope: (p.get('scope') ?? '').split(' ') });
      await vendor.connections.openExternal(raw, source);
    },
  };
  return { ...vendor, connections, requests, missingState };
}

const markers = ['synthetic-access-', 'synthetic-refresh-', 'synthetic-management', 'test-code'];
export function checkProfile(data: string, records: unknown[]) {
  assertCanaryFreeSync({ markers, roots: [data], payloads: [records] });
}
export function checked<T>(value: T): T {
  assertCanaryFreeSync({ markers, payloads: [value] });
  return value;
}
