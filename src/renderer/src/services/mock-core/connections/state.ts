import type { InputOf } from '../../procedures';
import type { ConnectMethodType } from '@koda/contracts/entities/integrations';
import type {
  IntegrationConnectEvent,
  McpAuthEvent,
  McpRuntimeEvent,
} from '@koda/contracts/entities/connection-flows';
import type { McpRuntimeView } from '@koda/contracts/entities/mcp';
import { fail } from '../kernel';
import { seedCatalogue } from './catalogue';
import type { Journal } from './stream';
import { seedServers } from './server';

type Owner = { clientId: string; until: number };
export type Probe = Owner & {
  id: string;
  mode: InputOf<'integrations.startConnect'>['mode'];
  method: ConnectMethodType;
  site?: string;
  region?: string;
  events: Journal<IntegrationConnectEvent>;
};
export type Authorization = Owner & { serverId: string; events: Journal<McpAuthEvent> };
export class Connections {
  readonly catalogue: ReturnType<typeof seedCatalogue>;
  readonly servers: ReturnType<typeof seedServers>;
  readonly auth = new Map<string, Authorization>();
  readonly probes = new Map<string, Probe>();
  readonly postgresIdentity = new Map<string, string>();
  readonly confirmations = new Map<string, Owner & { challenge: string }>();
  readonly jobs = new Map<string, Journal<McpRuntimeEvent>>();
  readonly imports = new Map<string, string>();
  readonly runtimes: McpRuntimeView[] = [
    { kind: 'node', source: 'system', pinned: '22', version: '22' },
    { kind: 'uv', source: 'none', pinned: '0.9.0' },
  ];
  constructor(demo: boolean) {
    this.catalogue = seedCatalogue(demo);
    this.servers = seedServers(demo);
  }
  entry(id: string) {
    return this.catalogue.get(id) ?? fail('integrations.not_found');
  }
  server(id: string) {
    return this.servers.get(id) ?? fail('mcp.not_found');
  }
  dispose() {
    for (const { events } of this.auth.values()) events.finish();
    for (const { events } of this.probes.values()) events.finish();
  }
  cancelAuth(id: string) {
    for (const row of this.auth.values()) {
      if (row.serverId !== id || row.events.end) continue;
      row.events.append({ state: 'cancelled' });
      row.events.finish();
    }
  }
  cancelConnect(id: string) {
    for (const row of this.probes.values()) {
      if (row.id !== id || row.events.end) continue;
      row.events.append({ state: 'cancelled' });
      row.events.finish();
    }
  }
}
