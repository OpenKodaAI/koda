/** Automations and calls of runs on a computer that works without this one (L18 §5.13). */
export type * from './ports';
export { HOME_TOOLS } from './ports';
export type {
  HomeCaller,
  HomeRequest,
  HomeResult,
  HomeTools,
  HomeWorker,
  HowItRuns,
  Verdict,
} from './home-tools';
export {
  AutomationIntakeV1Schema,
  AutomationSpecV1Schema,
  HomeAnswerSchema,
  HomeCallSchema,
  HostRunSchema,
  ObservedSchema,
  type AutomationIntakeV1,
  type AutomationSpecV1,
  type HandledEntry,
  type HostObserved,
  type HostRun,
} from './schemas';
export { newest, readIntake, valueText } from './intake';
export { createHostWork, noHosts, type HostWork } from './hosts';
