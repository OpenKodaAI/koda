/** `core/work/automations`: automations, routines and their webhooks (L18). */
export { createAutomations, type Automations } from './automations';
export type { ImportedRoutines } from './adopt';
export { eventTriggerOf } from './external';
export type { EventPath, EventStart, EventTrigger, ExternalStarts } from './external';
export { matches, parseFilter, type Filter } from './filter';
export type * from './ports';
export type { AgentRoutines } from './agent-routines';
export type { ForeignRun, HandOver, KnownDelivery } from './hand-over';
export type { InstalledAutomation, InstalledAutomations, InstalledFacts } from './installed';
export { readRunRow, type AutomationRow, type RunRow } from './rows';
