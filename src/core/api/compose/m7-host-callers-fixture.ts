import { HOST, type AutonomousHost } from '../../../../test/fixtures/m7-autonomous-host';
import type { Mirror } from '../../../../test/fixtures/m7-host-mirror';
import type { Desktop } from './m4-fixture';

/** Runs that go on at the host: this computer has the copy that the link keeps up to date. */
export function hostRuns(t: Desktop, host: AutonomousHost) {
  return {
    /** A run of this agent there. In a conversation of its own unless another one is named. */
    begin(agentId: string, more: Partial<Mirror> = {}): string {
      const ids = host.ids();
      return host.mirror({
        runId: ids.next('run'),
        sessionId: ids.next('ses'),
        conversationId: ids.next('cnv'),
        agentId,
        status: 'running',
        automationId: null,
        text: 'Working',
        at: t.clock.now(),
        ...more,
      });
    },
    /** Its last word there arrives here. */
    end(runId: string): void {
      host.settle(runId);
    },
    stored: () =>
      t.db.prepare('select call_id, tool, outcome from fake_home_calls order by rowid').all() as {
        call_id: string;
        tool: string;
        outcome: string;
      }[],
    events: () =>
      t.db.prepare('select name, outcome from fake_home_events order by rowid').all() as {
        name: string;
        outcome: string;
      }[],
    onHost: (runId: string) =>
      t.db.prepare('select host_id from runs where id = ?').pluck().get(runId) === HOST,
  };
}
