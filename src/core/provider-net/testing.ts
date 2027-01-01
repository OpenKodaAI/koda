import type { ModelProfile } from '@koda/contracts/entities/model';
import type { UsageEventInput } from '@koda/contracts/entities/usage';
import type { SecretRef } from '@koda/contracts/entities/vault';
import { FakeClock, KodaError, createTestIdGenerator } from '../kernel';
import { createRedactor, type ResolveOptions, type SecretRedactor } from '../secrets';
import { createEgress, type HostResolver } from './egress';
import { createFunnel, type DesktopServer, type CallPolicy, type Funnel } from './funnel';
import { createProviderNet, type ProviderNetDeps } from './index';
import type { NetConnection, NetCredential, ProviderNet } from './ports';
import { createTransport, type ProxyConfig, type Transport } from './transport';

/** Test helpers of provider-net (not exported from `index.ts`). */

/** A recognisable fake key: the canary tests search every output for it. */
export const CANARY_KEY = 'sk-canary-7f3a9c2e5b1d4086a1b2c3d4e5f60718';
export const CANARY_REF = 'secret://sec_01JZ0000000000000000000000' as SecretRef;

export interface FakeSecrets {
  resolve(ref: SecretRef, options?: ResolveOptions): string;
  calls: { ref: SecretRef; options: ResolveOptions | undefined }[];
}

export function fakeSecrets(value = CANARY_KEY): FakeSecrets {
  const calls: FakeSecrets['calls'] = [];
  return {
    calls,
    resolve(ref, options) {
      calls.push({ ref, options });
      return value;
    },
  };
}

export interface TestFunnel {
  funnel: Funnel;
  clock: FakeClock;
  secrets: FakeSecrets;
  transport: Transport;
  lookups: string[];
}

export function testFunnel(
  options: {
    userHosts?: string[];
    resolver?: HostResolver;
    proxy?: ProxyConfig;
    clock?: FakeClock;
    compiledHosts?: string[];
    /** Extra trusted CA (the loopback TLS fixture). */
    ca?: string;
    desktopServer?: DesktopServer;
  } = {},
): TestFunnel {
  const clock = options.clock ?? new FakeClock();
  const secrets = fakeSecrets();
  const lookups: string[] = [];
  const resolver: HostResolver = (host) => {
    lookups.push(host);
    return options.resolver ? options.resolver(host) : Promise.reject(new Error('no DNS in tests'));
  };
  const egress = createEgress({
    resolver,
    userHosts: { hosts: () => options.userHosts ?? [] },
    ...(options.compiledHosts ? { compiledHosts: options.compiledHosts } : {}),
  });
  const transport = createTransport(options.proxy ?? {}, options.ca ? { ca: options.ca } : {});
  return {
    funnel: createFunnel({
      ...{ egress, transport, secrets, clock },
      desktopServer: options.desktopServer,
    }),
    clock,
    secrets,
    transport,
    lookups,
  };
}

export function policy(overrides: Partial<CallPolicy> = {}): CallPolicy {
  return {
    firstByteMs: 90_000,
    idleMs: 120_000,
    maxBodyBytes: 1_000_000,
    maxRedirects: 3,
    ...overrides,
  };
}

/** Waits (real time, bounded) until `predicate` holds; for sockets the fake clock cannot drive. */
export async function until(predicate: () => boolean, tries = 20_000): Promise<void> {
  for (let i = 0; i < tries && !predicate(); i += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  if (!predicate()) throw new Error('condition not reached');
}

export interface TestNet {
  net: ProviderNet;
  clock: FakeClock;
  secrets: FakeSecrets;
  recorded: UsageEventInput[];
  redactor: SecretRedactor;
}

/** A full `ProviderNet` against the fake provider server (`KODA_TEST_PROVIDER_BASE` = `base`). */
export function testNet(base: string, overrides: Partial<ProviderNetDeps> = {}): TestNet {
  const clock = new FakeClock();
  const secrets = fakeSecrets();
  const redactor = createRedactor();
  // The real store primes the redactor with every value it resolves (L03 §5.6 layer 1).
  redactor.addSecret('sec_canary', 'canary', 'api-key', CANARY_KEY);
  const recorded: UsageEventInput[] = [];
  const net = createProviderNet({
    clock,
    ids: createTestIdGenerator(clock),
    secrets,
    redactor,
    usage: { record: (event) => recorded.push(event) },
    effort: {
      resolve: (saved, efforts) => ({
        effective: efforts.includes(saved) ? saved : (efforts[0] ?? null),
        adjusted: !efforts.includes(saved),
      }),
      native: () => null,
    },
    targets: {
      target: (id) => {
        throw new KodaError('provider.model_not_found', { detail: id });
      },
    },
    userHosts: { hosts: () => [] },
    resolver: () => Promise.reject(new Error('no DNS in tests')),
    testBase: base,
    ...overrides,
  });
  return { net, clock, secrets, recorded, redactor };
}

export function connection(
  brand: NetConnection['brand'],
  overrides: Partial<NetConnection> = {},
): NetConnection {
  const local = brand === 'ollama';
  return {
    id: 'prv_01JZ0000000000000000000001',
    brand,
    baseUrl: null,
    kind: local ? 'local' : brand === 'custom' ? 'custom' : 'catalog',
    name: brand,
    ...overrides,
  };
}

export const KEYED: NetCredential = {
  id: 'crd_01JZ0000000000000000000001',
  kind: 'api-key',
  secretRef: CANARY_REF,
};

/** A chat model profile for tests (L04 §2.6), with no reasoning control. */
export const PROFILE: ModelProfile = {
  slug: 'fake-model',
  name: 'Fake Model',
  family: 'fake',
  kind: 'chat',
  tier: 'fast',
  input: ['text'],
  output: ['text'],
  tools: true,
  structuredOutput: false,
  code: false,
  contextWindow: 128_000,
  maxOutput: 8_192,
  promptCaching: 'none',
  cacheTtls: [],
  nativeCompaction: null,
  contextEditing: false,
  nativeToolSearch: false,
  tokenCountEndpoint: false,
  webSearch: false,
  computerUse: null,
  efforts: [],
  defaultEffort: null,
  effortMap: {},
  runtime: 'native',
  deprecated: false,
  openWeights: false,
};
