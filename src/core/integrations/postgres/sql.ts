import * as z from 'zod';
import { KodaError } from '../../kernel';
import type { NativeDefinition } from '../native/ports';
import { statement } from './parser';

const identifier = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[^\0]+$/);
const table = z.strictObject({ schema: identifier, table: identifier });
const sqlInput = z.strictObject({ sql: z.string().min(1).max(65536) });
const listSchemas = 'SELECT schema_name FROM information_schema.schemata ORDER BY schema_name';
const listTables =
  'SELECT table_name,table_type FROM information_schema.tables WHERE table_schema=$1 ORDER BY table_name';
const describe =
  'SELECT column_name,data_type,is_nullable,column_default FROM information_schema.columns WHERE table_schema=$1 AND table_name=$2 ORDER BY ordinal_position';
const read = [
  ['list_schemas', z.strictObject({})],
  ['list_tables', table.omit({ table: true })],
  ['describe_table', table],
  ['query', sqlInput],
  ['explain', sqlInput],
] as const;
export function definitions(): NativeDefinition[] {
  return [
    ...read.map(([name, input]): NativeDefinition => ({
      name,
      scope: 'select',
      input,
      classes: ['read'],
    })),
    { name: 'execute', scope: 'write', input: sqlInput, classes: ['write', 'delete'] },
  ];
}
export async function operation(name: string, args: unknown) {
  const def = definitions().find((d) => d.name === name);
  if (!def) throw new KodaError('tool.not_found');
  const input = def.input.safeParse(args);
  if (!input.success) throw new KodaError('tool.invalid_input');
  const { schema, table, sql } = input.data as Record<string, string>;
  const values = [schema, table].filter((v): v is string => v !== undefined);
  const text =
    sql === undefined
      ? table
        ? describe
        : schema
          ? listTables
          : listSchemas
      : name === 'explain'
        ? 'EXPLAIN ' + sql
        : sql;
  if (name === 'explain' && sql) await statement(sql, true);
  const write = name === 'execute';
  return { text, values, write, ...(await statement(text, write)) };
}
export async function classifyPostgres(name: string, args: unknown) {
  return (await operation(name, args)).classes;
}
