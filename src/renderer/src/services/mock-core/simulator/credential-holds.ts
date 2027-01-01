import type { MockState } from '../state';
import type { MockRuns, RunSimDeps } from './runs';

export function selectedCredential(state: MockState, agentId: string, connectionId: string) {
  const agent = state.agent(agentId);
  const connection = state.providers.connections.find((c) => c.id === connectionId);
  const pin = agent.providerId === connectionId ? agent.credentialId : null;
  const id = pin ?? connection?.defaultCredentialId;
  return state.providers.credentialsOf(connectionId).find((credential) => credential.id === id);
}

/** A failed model call leaves its player parked on the next request, including prior tool results. */
export class CredentialHolds {
  private readonly waiting = new Map<string, string>();

  constructor(
    private readonly runs: MockRuns,
    private readonly deps: RunSimDeps,
  ) {}

  hold(runId: string, credentialId: string, rejected: boolean): void {
    const { providers } = this.deps.state;
    const credential = providers.credentials.find((row) => row.id === credentialId);
    if (rejected && credential) {
      credential.status = 'error';
      credential.lastError = 'provider.auth_failed';
      providers.touch(credential.connectionId);
    }
    this.waiting.set(runId, credentialId);
    const { log, run } = this.deps.sessions.run(runId);
    this.runs.transition(log, run, 'held', { holdReason: 'credentials' });
    // A test can finish between the preflight check and this scheduled hold.
    if (!rejected) this.recheck(runId);
  }

  clear(runId: string) {
    this.waiting.delete(runId);
  }

  tested(credentialId: string): void {
    for (const [runId, id] of this.waiting) if (id === credentialId) this.recheck(runId);
  }

  recheck(runId: string) {
    const id = this.waiting.get(runId);
    if (!id || this.runs.killSwitch) return;
    const credential = this.deps.state.providers.credentials.find((row) => row.id === id);
    if (credential?.status !== 'ok') return;
    const { log, run } = this.deps.sessions.run(runId);
    if (run.state !== 'held' || run.holdReason !== 'credentials') return;
    this.clear(runId);
    this.runs.transition(log, run, 'queued', { holdReason: null });
    this.runs.dispatch(log);
  }
}
