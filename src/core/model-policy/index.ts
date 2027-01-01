/**
 * Model policy (L04 §5.8, §5.9; M2 breakdown §3 C): the workspace `ModelDefaults`, role
 * resolution, the crossing and reachability rules, and the model checks agents and the engine use.
 */
export { createModelPolicy, type ModelPolicyDeps, type ModelPolicyModule } from './policy';
export { crossingFor } from './service';
export { sameRole } from './resolve';
export type * from './ports';
