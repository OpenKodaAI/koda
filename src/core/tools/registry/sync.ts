import type { Db, EventStore, WriteTx } from '../../db';
import type { Clock } from '../../kernel';
import { deriveDefinition } from './definition';
import { readRow } from './rows';
import type { AnyToolSpec } from './spec';

/**
 * The boot upsert of native definitions (L08 §2.1, AC 1). It never touches the covered columns
 * `classes_override` and `enabled`, nor `deferred_override` (the user's choice survives a reboot,
 * AC 46); a new row takes their defaults and `mac = 'unsigned'` until M's signer runs.
 */

export interface SyncResult {
  added: string[];
  changed: string[];
}

function emitChanged(
  events: EventStore,
  tx: WriteTx,
  name: string,
  origin: 'native' | 'fixture',
  change: 'added' | 'schema',
) {
  events.append(tx, {
    name: 'tool.definition_changed',
    principal: 'system',
    payload: { name, origin, change },
    entityKind: 'tool',
    entityId: name,
  });
}

/** Code-owned fields for both the boot upsert and repair of a deleted native override. */
export function nativeDefinitionRow(spec: AnyToolSpec, now: number) {
  const d = deriveDefinition(spec);
  return {
    origin: 'native',
    origin_ref: null,
    name: spec.name,
    group_key: spec.group,
    description: spec.description,
    input_schema: d.inputSchema,
    output_schema: d.outputSchema,
    classes: JSON.stringify(d.staticClasses),
    dynamic_classes: d.dynamicClasses ? 1 : 0,
    taints: spec.taints === false ? 0 : 1,
    persistence: spec.persistence ?? null,
    secret_ref_args: spec.acceptsSecretRefs ? JSON.stringify(spec.acceptsSecretRefs.args) : null,
    deferred_default: spec.deferred ? 1 : 0,
    timeout_ms: spec.timeout.defaultMs,
    timeout_max_ms: spec.timeout.maxMs,
    max_result_tokens: spec.maxResultTokens,
    concurrency: spec.concurrency,
    definition_hash: d.definitionHash,
    token_estimate: d.tokenEstimate,
    updated_at: now,
  };
}

export function syncDefinitions(
  deps: { db: Db; clock: Clock; events: EventStore },
  specs: readonly AnyToolSpec[],
  originOf: (spec: AnyToolSpec) => 'native' | 'fixture' = () => 'native',
): SyncResult {
  const result: SyncResult = { added: [], changed: [] };
  const now = deps.clock.now();
  deps.db.write((tx) => {
    const insert = tx.conn.prepare(
      `insert into tool_definitions (name, origin, origin_ref, group_key, description, input_schema,
         output_schema, classes, dynamic_classes, taints, persistence, secret_ref_args,
         deferred_default, timeout_ms, timeout_max_ms, max_result_tokens, concurrency,
         definition_hash, token_estimate, updated_at)
       values (@name, @origin, @origin_ref, @group_key, @description, @input_schema, @output_schema, @classes, @dynamic_classes,
         @taints, @persistence, @secret_ref_args, @deferred_default, @timeout_ms, @timeout_max_ms, @max_result_tokens,
         @concurrency, @definition_hash, @token_estimate, @updated_at)`,
    );
    const update = tx.conn.prepare(
      `update tool_definitions set group_key = @group_key, description = @description,
         input_schema = @input_schema, output_schema = @output_schema, classes = @classes,
         dynamic_classes = @dynamic_classes, taints = @taints, persistence = @persistence,
         secret_ref_args = @secret_ref_args, deferred_default = @deferred_default, timeout_ms = @timeout_ms,
         timeout_max_ms = @timeout_max_ms, max_result_tokens = @max_result_tokens, concurrency = @concurrency,
         definition_hash = @definition_hash, token_estimate = @token_estimate, updated_at = @updated_at
       where name = @name`,
    );
    for (const spec of specs) {
      const values = nativeDefinitionRow(spec, now);
      const existing = readRow(deps.db, spec.name);
      if (!existing) {
        insert.run(values);
        result.added.push(spec.name);
        emitChanged(deps.events, tx, spec.name, originOf(spec), 'added');
      } else if (
        existing.definition_hash !== values.definition_hash ||
        existing.classes !== values.classes ||
        existing.timeout_ms !== values.timeout_ms ||
        existing.deferred_default !== values.deferred_default ||
        existing.taints !== values.taints
      ) {
        update.run(values);
        result.changed.push(spec.name);
        emitChanged(deps.events, tx, spec.name, originOf(spec), 'schema');
      }
    }
  });
  return result;
}
