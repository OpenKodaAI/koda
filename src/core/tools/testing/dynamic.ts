import type { TestDb } from './run';
import type { DynamicToolDefinition, DynamicToolSource } from '../ports';

/** Fixture discovery is independent from the index so tests can mutate either side. */
export function discoveryFixture(t: TestDb) {
  const definitions = new Map<string, DynamicToolDefinition>();
  const source: DynamicToolSource = {
    list: () => [...definitions.values()],
    lookup: (name) => definitions.get(name),
    target() {
      throw new Error('discovery must not route a call');
    },
    execute() {
      throw new Error('discovery must not dispatch a call');
    },
  };
  function add(name: string, opts: Partial<Omit<DynamicToolDefinition, 'name'>> = {}) {
    const item: DynamicToolDefinition = {
      name,
      origin: 'mcp',
      originRef: 'mcp_fixture',
      description: 'remote tool',
      inputSchema: { type: 'object' },
      declared: ['read'],
      defaults: ['network'],
      timeoutMs: 60000,
      tokenEstimate: 9000,
      hash: 'a'.repeat(64),
      ...opts,
    };
    definitions.set(name, item);
    t.db.conn
      .prepare(
        `insert into tool_definitions(name,origin,origin_ref,group_key,description,input_schema,classes,
  timeout_ms,timeout_max_ms,definition_hash,token_estimate,updated_at) values(?,?,?,?,?,?,?,?,?,?,?,0)`,
      )
      .run(
        name,
        item.origin,
        item.originRef,
        item.origin,
        item.description,
        JSON.stringify(item.inputSchema),
        JSON.stringify([...item.declared, ...item.defaults]),
        item.timeoutMs,
        item.timeoutMs,
        item.hash,
        item.tokenEstimate,
      );
  }
  return { source, add };
}
