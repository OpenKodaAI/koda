import type { OutputOf } from '@/services';
import type { Provider, ProviderBrand } from '@/domain';
import { agentCli, coreProviderId, isAgentCli } from '@/services';

type RuntimeEntry = OutputOf<'runtimes.list'>[number];
export type AcpAgent = OutputOf<'runtimes.addAcpAgent'>['value'];
export type RuntimeLogin = RuntimeEntry['credentials'][number] & {
  isolated?: boolean;
  sameAccountAsSystem?: boolean;
};

export type Installation = Omit<RuntimeEntry, 'credentials'> & {
  disclosureVersion?: number;
  installable?: boolean;
  loginAvailable?: boolean;
  oneShot?: boolean;
  acpAgent?: AcpAgent;
  credentials: RuntimeLogin[];
};
export const localTarget = 'hst_local';
export function targetOf(hostId: Installation['hostId']) {
  return hostId === localTarget ? {} : { hostId };
}
export function family(kind: Installation['kind']) {
  return isAgentCli(kind) ? kind : 'acp';
}
export function protocol(kind: Installation['kind']) {
  return agentCli(kind).runtime;
}
export function forBrand(entry: Installation, brand: ProviderBrand) {
  return agentCli(entry.kind).brand === brand;
}
export function matchesProvider(entry: Installation, provider: Provider) {
  if (!forBrand(entry, provider.brand)) return false;
  if (provider.brand !== 'acp') return !provider.removable;
  return (
    entry.acpAgent?.connectionId === coreProviderId(provider.id) ||
    provider.credentials.some((c) => entry.credentials.some((login) => login.id === c.id))
  );
}
export function active(entry: Installation) {
  return entry.flagEnabled && entry.disclosureAccepted;
}
export function needsReview(entry: Installation) {
  return family(entry.kind) === 'acp' && !entry.acpAgent?.trusted;
}
export function detected(entry: Installation) {
  return entry.installed && entry.supported && !needsReview(entry);
}
export function usable(entry: Installation) {
  return active(entry) && detected(entry);
}
export function signedIn(entry: Installation) {
  return usable(entry)
    ? entry.credentials.filter((c) => c.status === 'ok' && c.hostId === entry.hostId)
    : [];
}
