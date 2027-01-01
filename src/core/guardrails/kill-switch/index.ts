export { createKillSwitch, type KillSwitchDeps, type KillSwitchService } from './service';
export { createKillSwitchHost, KILL_SWITCH_SHORTCUT_ID, type KillSwitchHost } from './host';
export { createNarrowings, type Narrowing, type Narrowings, type CoveredChange } from './covered';
export type {
  CoveredTicket,
  CoveredWrites,
  InFlightWork,
  IntegrityStates,
  KillSwitchApprovals,
  KillSwitchBridge,
  KillSwitchRuns,
  SandboxStates,
} from './ports';
