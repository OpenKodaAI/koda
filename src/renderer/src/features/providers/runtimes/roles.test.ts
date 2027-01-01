import { expect, it } from 'vitest';
import type { Model, Provider } from '@/domain';
import { modelAccounts } from './ModelCredential';
import { canRunOnce } from './roles';

const cli = {
  id: 'crd_local',
  connectionId: 'p',
  kind: 'cli',
  status: 'ok',
  label: 'Work',
  isDefault: true,
  rotateOnLimit: false,
} as const;
const provider: Provider = {
  id: 'p',
  name: 'Test',
  brand: 'openai',
  auth: 'subscription',
  status: 'connected',
  enabled: true,
  credentials: [cli],
  models: [],
  usage: [],
  usageState: 'unknown',
  removable: false,
  maxInFlight: 1,
  maxConcurrentRuns: 1,
  description: '',
};
const chat: Model = {
  id: 'p:chat',
  providerId: 'p',
  name: 'Chat',
  slug: 'chat',
  contextWindow: 4,
  inputPricePerMTok: null,
  outputPricePerMTok: null,
  capabilities: [],
  enabled: true,
  tier: 'fast',
  efforts: [],
  available: true,
  profileSource: 'runtime',
  kind: 'chat',
};
const entry = {
  kind: 'codex' as const,
  hostId: 'hst_local' as const,
  installed: true,
  version: null,
  supported: true,
  flagEnabled: true,
  disclosureAccepted: true,
  credentials: [{ ...cli, hostId: 'hst_local' as const }],
  oneShot: true,
};
it('L04 AC 28: same provider and slug require the selected runtime and a signed-in qualifying login', () => {
  const native = { ...chat, runtime: 'native' as const };
  const external = { ...chat, runtime: 'codex' as const };
  expect(canRunOnce(native, provider, [])).toBe(true);
  expect(canRunOnce(external, provider, [])).toBe(false);
  expect(canRunOnce(external, provider, [entry])).toBe(true);
  expect(canRunOnce(external, provider, [{ ...entry, oneShot: false }])).toBe(false);
  expect(canRunOnce(external, provider, [{ ...entry, credentials: [] }])).toBe(false);
  expect(canRunOnce(external, provider, [{ ...entry, flagEnabled: false }])).toBe(false);
  expect(canRunOnce({ ...external, available: false }, provider, [entry])).toBe(false);
});

it('L05 AC 7: pin only matching credentials on the local execution target', () => {
  const key = { ...cli, id: 'crd_key', kind: 'api-key' as const };
  const mixed = { ...provider, credentials: [cli, key] };
  const external = { ...chat, runtime: 'codex' as const };
  expect(modelAccounts(external, mixed, [entry])).toEqual([cli]);
  const native = { ...chat, runtime: 'native' as const };
  expect(modelAccounts(native, mixed, [entry])).toEqual([key]);
  expect(modelAccounts(external, mixed, [{ ...entry, hostId: 'hst_other' }])).toEqual([]);
  expect(modelAccounts(external, mixed, [{ ...entry, kind: 'copilot' }])).toEqual([]);
  expect(modelAccounts(external, mixed, [{ ...entry, disclosureAccepted: false }])).toEqual([]);
  expect(modelAccounts(chat, mixed, [entry])).toEqual([]);
});
