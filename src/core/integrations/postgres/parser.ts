import * as z from 'zod';
import { KodaError } from '../../kernel';
import type { ToolClass } from '@koda/contracts/entities/tool';

const invalid = () => new KodaError('integrations.sql_unparsable');
const multiple = () => new KodaError('integrations.sql_multiple_statements');
const node = z.record(z.string(), z.unknown());
type Node = z.infer<typeof node>;
const tree = z.object({ stmts: z.array(z.object({ stmt: node })) });
async function parse(sql: string) {
  if (sql.includes('\0') || Buffer.from(sql).toString() !== sql) throw invalid();
  const parser = await import('libpg-query')
    .then(async (mod) => {
      await mod.loadModule();
      return mod;
    })
    .catch(() => {
      throw new KodaError('integrations.method_unavailable');
    });
  try {
    return tree.parse(parser.parseSync(sql)).stmts;
  } catch {
    throw invalid();
  }
}
function tag(stmt: Node) {
  const keys = Object.keys(stmt);
  if (keys.length !== 1 || !keys[0]?.endsWith('Stmt')) throw invalid();
  return keys[0];
}
function refuse(node: string): never {
  throw new KodaError('integrations.sql_not_read_only', { params: { node } });
}
const analysis = z.array(
  z.object({ DefElem: z.object({ defname: z.string(), arg: z.unknown().optional() }) }),
);
function analyze(option: unknown) {
  const options = analysis.safeParse(option ?? []);
  if (!options.success) throw invalid();
  return options.data.some(({ DefElem: { defname, arg } }) => {
    if (defname !== 'analyze') return false;
    const value = z.object({ String: z.object({ sval: z.string() }) }).safeParse(arg);
    if (value.success)
      return !['false', 'off', 'no', '0'].includes(value.data.String.sval.toLowerCase());
    return !z.object({ Integer: z.object({ ival: z.literal(0).optional() }) }).safeParse(arg)
      .success;
  });
}
function readRoot(stmt: Node): Node {
  const type = tag(stmt);
  if (type === 'SelectStmt' || type === 'VariableShowStmt') return stmt;
  if (type !== 'ExplainStmt') refuse(type);
  const explain = z
    .object({ query: node, options: z.unknown().optional() })
    .safeParse(stmt.ExplainStmt);
  if (!explain.success) throw invalid();
  const query = explain.data.query;
  const inner = tag(query);
  if (inner === 'SelectStmt') return query;
  if (
    analyze(explain.data.options) ||
    !['UpdateStmt', 'DeleteStmt', 'InsertStmt', 'MergeStmt'].includes(inner)
  )
    refuse(inner);
  // Plain EXPLAIN plans this DML without running it. Its CTEs still need inspection.
  return node.parse(query[inner]);
}
function* properties(root: Node) {
  const queue: unknown[] = [root];
  while (queue.length) {
    const value = queue.pop();
    if (!value || typeof value !== 'object') continue;
    for (const [key, child] of Object.entries(value)) {
      yield key;
      queue.push(child);
    }
  }
}
export async function statement(
  sql: string,
  write: boolean,
): Promise<{ classes: ToolClass[]; supported: boolean }> {
  const stmts = await parse(sql);
  if (stmts.length > 1) throw multiple();
  const stmt = stmts[0]?.stmt;
  if (!stmt) throw invalid();
  if (!write) {
    for (const key of properties(readRoot(stmt))) {
      if (
        key === 'lockingClause' ||
        key === 'intoClause' ||
        (key.endsWith('Stmt') &&
          /^[A-Z]/.test(key) &&
          !['SelectStmt', 'VariableShowStmt'].includes(key))
      )
        refuse(key);
    }
    return { classes: ['read'], supported: true };
  }
  const kind = tag(stmt);
  let destructive = false;
  for (const key of properties(stmt)) {
    if (
      key === 'intoClause' ||
      (key.endsWith('Stmt') &&
        /^[A-Z]/.test(key) &&
        !['SelectStmt', 'InsertStmt', 'UpdateStmt', 'VariableShowStmt'].includes(key))
    )
      destructive = true;
  }
  const copy = z.object({ filename: z.string() }).safeParse(stmt.CopyStmt);
  const supported = kind !== 'TransactionStmt' && (kind !== 'CopyStmt' || copy.success);
  return { classes: destructive ? ['write', 'delete'] : ['write'], supported };
}
