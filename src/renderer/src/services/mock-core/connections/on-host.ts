import type { McpConfig } from '@koda/contracts/entities/mcp';
import { KodaError } from '@koda/contracts/errors';
import type { MockContext } from '../handlers/types';
import { need } from '../hosts/link';

/** The oldest runtimes that a server of a package starts with (L24b §5.34). */
function fits(kind: 'node' | 'uv', version: string) {
  const [major = 0, minor = 0] = version.split('.').map(Number);
  return kind === 'node' ? major >= 20 : major > 0 || minor >= 4;
}

/** What the review of a server finds on its host (L15 §5.15). The host is connected for it. */
export async function reviewOnHost(ctx: MockContext, { hostId, launch, sandbox }: McpConfig) {
  if (!hostId) return;
  const host = ctx.state.hosts.requireTarget(hostId);
  await need(ctx, host);
  const { capabilities: caps, managedRuntimes } = host;
  if (sandbox && !caps?.sandbox.mechanism)
    throw new KodaError('mcp.sandbox_unavailable', {
      params: { reason: caps?.sandbox.reasonKey ?? 'no_os_sandbox' },
    });
  const missing = (tool: string) => new KodaError('mcp.runtime_missing', { params: { tool } });
  if (launch?.kind === 'oci' && !caps?.docker) throw missing('docker');
  if (launch?.kind !== 'npm' && launch?.kind !== 'pypi') return;
  const kind = launch.kind === 'npm' ? 'node' : 'uv';
  const own = caps?.[kind];
  if (!(own && fits(kind, own)) && !managedRuntimes.some((one) => one.kind === kind))
    throw missing(kind);
}
