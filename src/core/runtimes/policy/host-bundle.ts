import type { PermissionMode } from '@koda/contracts/entities/common';
import { BundleLoginSchema, type BundleLogin } from '@koda/contracts/link/logins';
import { KodaError } from '../../kernel';
import type { HostRuntimeDispatchDeps, PolicyFacts, RunCaps } from './ports';

export interface HostRuntimeRun {
  agentId: string;
  hostId: string;
  /** A login of this host. A login is never replaced by another one of the same account here. */
  credentialId: string;
  mode: PermissionMode;
  externalAcks: PolicyFacts['externalAcks'];
  caps: RunCaps;
}

/**
 * What the Core of a host learns about a login of its own before an agent program runs there (L05
 * §5.14.3). This desktop decides with the last thing it knows about that host. The host decides
 * again with what it finds, and may only narrow this.
 */
export function createHostRuntimeDispatch({ installs, policy }: HostRuntimeDispatchDeps) {
  return ({ hostId, credentialId, caps, ...run }: HostRuntimeRun): BundleLogin => {
    const { facts, configDir, disclosureVersion } = installs.hostFacts(credentialId, hostId);
    const { mode, ackId, ackRows } = policy.dispatch({ ...facts, ...run, targetKey: hostId }, caps);
    const login = BundleLoginSchema.safeParse({
      ...{ credentialId, kind: facts.runtime, installation: facts.installation, configDir },
      ...{ disclosureVersion, ackVersion: facts.ackVersion, permissionMode: mode },
      ...(ackId ? { fullAccessAckId: ackId, ackRows } : {}),
    });
    if (!login.success) throw new KodaError('runtime.blocked_by_policy');
    return login.data;
  };
}
