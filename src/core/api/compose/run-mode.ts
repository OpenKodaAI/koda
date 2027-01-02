import { permissionModeRank, type PermissionMode } from '@koda/contracts/entities/common';

/** What the mode of a run depends on, beside what somebody chose for the chat (L09 §5.1). */
export interface RunModeRow {
  session_id: string;
  agent_id: string;
  run_mode: string | null;
  runtime: string | null;
  host_id: string | null;
  unattended: number | null;
  initiating_principal: string | null;
}

const wider = (a: PermissionMode, b: PermissionMode) =>
  permissionModeRank(a) > permissionModeRank(b);

/**
 * The mode that a run has now: the one it started with, or the one chosen for the chat since (L06
 * §5.8, R5845). A lower one holds from the next step of any run. So does a wider one when the person
 * who chose it waits for this run at this computer. It keeps every cap of §5.1, which
 * `effectiveMode` applies again. Three kinds of run keep the mode they began with: a plan that
 * somebody asked for, a run that no person here waits for, and one that a host decides.
 */
export function modeOfRun(
  row: RunModeRow,
  started: PermissionMode | null,
  chosen: PermissionMode,
  /** Every weakness of this CLI with Full access is accepted (L05 §5.15). */
  acknowledged: (agentId: string, sessionId: string) => boolean,
): PermissionMode {
  if (started === null || !wider(chosen, started)) return chosen;
  const native = (row.runtime ?? 'native') === 'native';
  if (
    started === 'plan' ||
    row.unattended !== 0 ||
    row.initiating_principal !== 'local-desktop' ||
    (native && row.host_id !== null)
  )
    return started;
  if (chosen !== 'full-access' || native) return chosen;
  // The CLI still runs with the mode it was started with. Koda answers what it asks.
  if (acknowledged(row.agent_id, row.session_id)) return chosen;
  return wider('auto-edit', started) ? 'auto-edit' : started;
}
