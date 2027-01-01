import type { ModelProfile } from '@koda/contracts/entities/model';
import type { ConnectionInfo, ModelInfo, ProviderDirectory } from '../../providers';
export const PRV = 'prv_01JF0000000000000000000001';
export const LOCAL_PRV = 'prv_01JF0000000000000000000002';
export const PROFILE: ModelProfile = {
  slug: 'm',
  name: 'M',
  family: 'f',
  kind: 'chat',
  tier: 'flagship',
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
  efforts: ['low', 'high'],
  defaultEffort: 'low',
  effortMap: {},
  runtime: 'native',
  deprecated: false,
  openWeights: false,
};

function connection(over: Partial<ConnectionInfo>): ConnectionInfo {
  return {
    id: PRV,
    brand: 'openai',
    name: 'OpenAI',
    baseUrl: null,
    catalogueProvider: 'openai',
    enabled: true,
    removable: false,
    status: 'connected',
    defaultCredentialId: 'crd_01JF0000000000000000000001',
    defaultCredentialKind: 'api-key',
    ...over,
  };
}

export function model(over: Partial<ModelInfo>): ModelInfo {
  return {
    id: `${PRV}:m`,
    connectionId: PRV,
    slug: 'm',
    catalogueKey: 'openai/m',
    profile: PROFILE,
    profileSource: 'catalogue',
    enabled: true,
    available: true,
    priceRuleId: null,
    ...over,
  };
}

export function directory(): ProviderDirectory {
  const connections = [
    connection({}),
    connection({
      id: LOCAL_PRV,
      brand: 'ollama',
      removable: true,
      defaultCredentialKind: 'local',
      defaultCredentialId: 'crd_01JF0000000000000000000002',
    }),
  ];
  const models = [model({}), model({ id: `${LOCAL_PRV}:l`, connectionId: LOCAL_PRV, slug: 'l' })];
  return {
    connections: () => connections,
    connection: (id) => connections.find((c) => c.id === id),
    isConnected: () => true,
    credentials: () => [],
    credential: (id) =>
      id === 'crd_01JF0000000000000000000002'
        ? {
            id,
            connectionId: LOCAL_PRV,
            kind: 'local',
            status: 'ok',
            rotateOnLimit: false,
            secret: null,
          }
        : undefined,
    model: (id) => models.find((m) => m.id === id),
    models: (id) => models.filter((m) => id === undefined || m.connectionId === id),
  };
}
