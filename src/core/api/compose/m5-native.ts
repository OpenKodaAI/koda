import * as z from 'zod';
import { SECURE_FORM_TTL_MS } from '@koda/contracts/entities/vault';
import type { Db } from '../../db';
import type {
  IntegrationCataloguePort,
  NativeConnectors,
  NativeDefinition,
  PostgresConnector,
} from '../../integrations';
import { nativeRequestTimeoutMs } from '../../integrations';
import {
  canonicalJson,
  estimateTokens,
  normaliseToolName,
  toolDigest,
  sortClasses,
} from '../../tools';
import { KodaError } from '../../kernel';

interface Deps {
  db: Db;
  catalogue: IntegrationCataloguePort;
  native: Pick<NativeConnectors, 'definitions'>;
  postgres?: Pick<PostgresConnector, 'definitions'>;
}
function requestBudget(id: string, tool: string) {
  if (id === 'postgres') return 320_000;
  if (id === 'vercel' && tool === 'set_env') return SECURE_FORM_TTL_MS + nativeRequestTimeoutMs;
  return nativeRequestTimeoutMs;
}
function compile(id: string, label: string, def: NativeDefinition) {
  const name = normaliseToolName(id + '__' + def.name);
  const description = label + ' · ' + def.name.replaceAll('_', ' ') + ' (' + def.scope + ')';
  const inputSchema = z.toJSONSchema(def.input, { target: 'draft-2020-12', io: 'input' });
  const tool = { name: def.name, description, inputSchema };
  const json = canonicalJson(tool);
  const row = {
    name,
    tool,
    hash: toolDigest(json),
    tokenEstimate: estimateTokens(json),
    risk: sortClasses([...def.classes, 'network']),
  };
  return {
    integrationId: id,
    row,
    timeout: requestBudget(id, def.name),
    declared: def.classes,
  };
}
export type NativeOperation = ReturnType<typeof compile>;

export function nativeInventory({ db, catalogue, native, postgres }: Deps) {
  const entries = new Map(catalogue.entries().map((entry) => [entry.id, entry]));
  const definitions = new Map<string, ReadonlyMap<string, NativeOperation>>();
  const stored = db.conn.prepare<[], { id: string }>(
    'SELECT DISTINCT integration_id as id FROM integration_accounts ORDER BY integration_id',
  );
  const present = db.conn.prepare<[string]>(
    'SELECT 1 FROM integration_accounts WHERE integration_id=? LIMIT 1',
  );
  function operations(id: string) {
    const current = definitions.get(id);
    if (current) return current;
    const result = new Map<string, NativeOperation>();
    const entry = entries.get(id);
    if (!entry) return result;
    const delivery = catalogue.delivery ?? 'm5';
    if (
      (entry.delivery <= delivery || catalogue.ready?.has(id)) &&
      entry.native &&
      (entry.kind === 'native' || delivery >= 'm6')
    ) {
      const tools = id === 'postgres' ? (postgres?.definitions() ?? []) : native.definitions(id);
      for (const def of tools) {
        const op = compile(id, entry.name, def);
        if (result.has(op.row.name)) throw new KodaError('tool.name_conflict');
        result.set(op.row.name, op);
      }
    }
    definitions.set(id, result);
    return result;
  }
  return {
    index(id: string): ReadonlyMap<string, NativeOperation> {
      return present.get(id) ? operations(id) : new Map();
    },
    *list() {
      for (const { id } of stored.all()) yield* operations(id).values();
    },
  };
}
