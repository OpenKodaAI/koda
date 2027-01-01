import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';
import { setDataLayerForTests } from '@/services/data/runtime';
import {
  createHarness,
  fixtureId,
  installCrypto,
  type Harness,
  type HarnessOptions,
} from '@/services/data/test-harness';
import type { IntegrationAccountView } from '@/services/integrations';
import { initI18n } from '@/shared/i18n';
import { useIntegrations } from '../store';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';

installCrypto();
let active: Harness | undefined;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useIntegrations.getState().openConnect(null);
  setDataLayerForTests(undefined);
  active?.layer.dispose();
  active?.core.dispose();
  active = undefined;
});

export function setupConnections(options: HarnessOptions = {}, locale: 'en' | 'pt-BR' = 'en') {
  initI18n({ integrations: { en, 'pt-BR': ptBR } }, locale);
  active = createHarness({ target: 'desktop', params: 'live=off', ...options });
  setDataLayerForTests(active.layer);
  return active;
}

export function testAccount(name: string, overrides: Partial<IntegrationAccountView>) {
  return {
    id: fixtureId('acc', name),
    name,
    handle: name,
    method: 'token',
    status: 'connected',
    connectedAt: '2026-01-04T00:00:00Z',
    agentIds: [],
    isDefault: true,
    allowOnHosts: false,
    apiCredentialSet: false,
    apiScopes: [],
    ...overrides,
  } satisfies IntegrationAccountView;
}

export function postgresHarness(options: HarnessOptions = {}, locale: 'en' | 'pt-BR' = 'en') {
  const harness = setupConnections(options, locale);
  const entry = harness.core.state.connections.entry('postgres');
  entry.view.available = true;
  entry.methods = entry.methods.map(({ type, fields }) => ({ type, fields, available: true }));
  useIntegrations.getState().openConnect('postgres');
  return harness;
}
