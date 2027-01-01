/**
 * Per-procedure metadata (L01 §3.2). The types, defaults and helpers are `procedure-meta.ts`
 * (zod-free; renderer code may import them). The map of every procedure is `rpc/meta.ts`: it holds
 * `accessFor`/`topics`/`scopeFor` functions built on the Zod entity schemas, so it is not zod-free.
 */
export * from './procedure-meta';

/**
 * Kept so `@koda/contracts/meta` keeps working for the Core. These pull Zod: renderer code must not
 * import them at runtime.
 *
 * @deprecated import `meta`, `procedureMeta` and `capabilities` from `@koda/contracts/rpc`.
 */
export { capabilities, meta, procedureMeta, type ProcedurePath } from './rpc/meta';
