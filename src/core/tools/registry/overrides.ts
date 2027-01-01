import type { ToolClass, ToolDefinitionView } from '@koda/contracts/entities/tool';
import type { Principal } from '@koda/contracts/principal';
import type { ChangeFeed, CommandResult, Db, EventStore, WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import type { ToolCoveredWrites } from '../ports';
import { effectiveClasses, removesClasses, sortClasses } from './effective';
import type { Registry } from './registry';
import { coveredValues, readRow } from './rows';

/**
 * `tools.setOverride` (L08 §3.2): a covered write of `classes_override` and `enabled` through M's
 * protocol, and the uncovered `deferred_override`. Native classes can only be added to
 * (`tool.override_narrows_native`). A widening while the vault is locked fails `vault.locked`; a
 * narrowing goes to L03's overlay and takes effect at once (AC 46).
 */

export interface OverrideInput {
  /** Who asks (adv-m3 tools #24): only `local-desktop` may override (also the meta's rule). */
  principal?: Principal | undefined;
  name: string;
  enabled?: boolean | undefined;
  classes?: readonly ToolClass[] | null | undefined;
  deferred?: boolean | null | undefined;
}

export interface OverrideDeps {
  db: Db;
  feed: ChangeFeed;
  events: EventStore;
  covered: ToolCoveredWrites;
  registry: Registry;
}

/** The MAC's canonical bytes over the two covered columns (L03 §5.14). */
export function overrideCanonical(classesOverride: string | null, enabled: number): Buffer {
  return Buffer.from(JSON.stringify([classesOverride, enabled]));
}

function sourceKey(source: ReturnType<Registry['overrideSource']>) {
  return JSON.stringify([source.originRef, source.hash, source.declared, source.defaults]);
}

export async function setOverride(
  deps: OverrideDeps,
  input: OverrideInput,
): Promise<CommandResult<ToolDefinitionView>> {
  if (input.principal !== undefined && input.principal !== 'local-desktop') {
    throw new KodaError('rpc.forbidden', { params: { reason: 'local_only' } });
  }
  const row = readRow(deps.db, input.name);
  if (!row) throw new KodaError('tool.not_found', { params: { name: input.name } });
  const source = deps.registry.overrideSource(input.name);
  const key = sourceKey(source);
  const { declared, defaults } = source;
  const classes = JSON.stringify(sortClasses([...declared, ...defaults]));
  const current = coveredValues({ ...row, classes }, deps.covered);
  const nextOverride =
    input.classes === undefined
      ? current.override
      : input.classes === null
        ? null
        : sortClasses(input.classes);
  if (row.origin === 'native' && nextOverride && removesClasses(declared, nextOverride)) {
    throw new KodaError('tool.override_narrows_native', { params: { name: input.name } });
  }
  const before = effectiveClasses({
    origin: row.origin,
    declared,
    defaults,
    override: current.override,
  });
  const after = effectiveClasses({
    origin: row.origin,
    declared,
    defaults,
    override: nextOverride,
  });
  const nextEnabled = input.enabled ?? current.enabled;
  const coveredChange = input.classes !== undefined || input.enabled !== undefined;
  const widens = removesClasses(before, after) || (nextEnabled && !current.enabled);
  const overrideText = nextOverride === null ? null : JSON.stringify(nextOverride);

  const finish = (write: (tx: WriteTx) => void) =>
    deps.db.write((tx) => {
      const latest = deps.registry.overrideSource(input.name);
      if (sourceKey(latest) !== key) throw new KodaError('mcp.tool_changed');
      write(tx);
      if (input.deferred !== undefined) {
        const value = input.deferred === null ? null : input.deferred ? 1 : 0;
        tx.conn
          .prepare('update tool_definitions set deferred_override = ? where name = ?')
          .run(value, input.name);
      }
      deps.events.append(tx, {
        name: 'tool.definition_changed',
        principal: input.principal ?? 'local-desktop',
        payload: {
          name: input.name,
          origin: row.origin === 'native' ? 'native' : row.origin === 'mcp' ? 'mcp' : 'integration',
          change: 'override',
        },
        entityKind: 'tool',
        entityId: input.name,
      });
      return deps.feed.append(tx, [{ topic: 'tools', entityId: input.name, op: 'upsert' }]);
    });

  let changeSeq: number;
  if (!coveredChange) {
    changeSeq = finish(() => undefined);
  } else if (!deps.covered.vaultUnlocked()) {
    if (widens) throw new KodaError('vault.locked');
    changeSeq = finish((tx) => {
      if (input.classes !== undefined && overrideText !== null)
        deps.covered.narrow(tx, input.name, 'classes_override', overrideText);
      if (input.enabled === false) deps.covered.narrow(tx, input.name, 'enabled', '0');
    });
  } else {
    const values = { classes_override: overrideText, enabled: nextEnabled ? 1 : 0 };
    const ticket = await deps.covered.prepare({
      table: 'tool_definitions',
      key: input.name,
      values,
    });
    changeSeq = finish((tx) => {
      tx.conn
        .prepare('update tool_definitions set classes_override = ?, enabled = ? where name = ?')
        .run(values.classes_override, values.enabled, input.name);
      deps.covered.rowMac(
        tx,
        input.name,
        overrideCanonical(values.classes_override, values.enabled),
        ticket,
      );
    });
  }
  return { value: deps.registry.view(input.name), changeSeq };
}
