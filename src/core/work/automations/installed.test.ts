import { describe, expect, it, onTestFinished } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import type { InstalledAutomation } from '.';
import { automationHarness, HOUR } from './testing';

/** An automation that a desktop put on this host. */

const ID = 'aut_01J00000000000000000000001';
const RTN = 'rtn_01J00000000000000000000001';

function host() {
  const base = migratedTestDb();
  const h = automationHarness(base);
  onTestFinished(async () => {
    await h.down();
    base.close();
  });
  const agentId = h.addAgent();
  const spec = (more: Partial<InstalledAutomation> = {}): InstalledAutomation => ({
    ...{ id: ID, agentId, name: 'Watch', prompt: 'Look at it', maxRunSeconds: 86_400 },
    trigger: {
      ...{ kind: 'schedule', label: 'Hourly', overlap: 'queue', cron: '0 * * * *', tz: 'UTC' },
      ...{ missed: 'catch-up', catchUpMax: 2 },
    },
    ...{ maxRunsPerHour: 100, skipIfUnchanged: false, precheck: null, author: 'user' },
    ...{ originModeCap: null, chainDepth: 0, handoffAfter: null, webhookSecretRef: null },
    ...more,
  });
  const { installed } = h.automations;
  const place = (automation = spec(), since?: number | null) =>
    h.db.write((tx) => {
      installed.place(tx, automation);
      installed.turnOn(tx, automation.id, since);
    });
  return { h, spec, place, installed, agentId };
}

describe('L18 §5.13.2: an installed automation', () => {
  it('owes what came after the last occurrence of the desktop, and nothing before it', async () => {
    const { h, place } = host();
    const hour = Math.floor(h.now() / HOUR) * HOUR;
    // The desktop fired the one five hours ago. Two of the missed ones are caught up, and this hour is on time.
    place(undefined, hour - 5 * HOUR);
    await h.flush();
    h.clock.advance(1);
    await h.flush();
    const rows = h.runs(ID);
    expect(rows.filter(({ cause }) => cause === 'catch-up').map((run) => run.scheduled_at)).toEqual(
      [hour - 2 * HOUR, hour - HOUR],
    );
    expect(rows.find(({ skip_reason }) => skip_reason === 'missed')?.missed_count).toBe(2);
  });

  it('counts from now when it was off, and keeps its place through an edit of its words', async () => {
    const { h, spec, place, installed } = host();
    place();
    const next = installed.facts(ID)?.nextRunAt ?? 0;
    expect(next).toBeGreaterThan(h.now());
    place(spec({ prompt: 'Look twice' }));
    expect(installed.facts(ID)).toMatchObject({ nextRunAt: next, enabled: true });
    expect(h.row(ID).prompt).toBe('Look twice');

    h.db.write((tx) => installed.turnOff(tx, ID, 'agent-archived'));
    expect(installed.facts(ID)).toMatchObject({ enabled: false, pausedReason: 'agent-archived' });
    h.clock.advance(5 * HOUR);
    h.db.write((tx) => installed.turnOn(tx, ID));
    await h.flush();
    expect(h.runs(ID)).toEqual([]);
    expect(installed.facts(ID)?.nextRunAt).toBeGreaterThan(h.now());
  });

  it('delivers nothing here, also as a routine', async () => {
    const { h, spec, place, installed } = host();
    place(spec({ id: RTN }));
    h.clock.advance(HOUR);
    await h.flush();
    await h.end({ text: 'All is well' });
    expect(h.runs(RTN)).toMatchObject([
      { status: 'success', summary: 'All is well', output_message_id: null, delivered_at: null },
    ]);
    expect(h.deliveries).toEqual([]);
    h.db.write((tx) => installed.drop(tx, RTN));
    expect(installed.facts(RTN)).toBeUndefined();
  });

  it('keeps its token for as long as it is a webhook, and has none otherwise', () => {
    const { spec, place, installed } = host();
    const ref = 'secret://sec_01J00000000000000000000001';
    const hook = spec({
      ...{ webhookSecretRef: ref },
      trigger: {
        ...{ kind: 'webhook', label: '', overlap: 'queue', scheme: 'standard', filter: '' },
        payloadIsRequest: false,
      },
    });
    place(hook);
    const token = installed.facts(ID)?.webhookToken;
    expect(token).toHaveLength(43);
    place({ ...hook, name: 'Another' });
    expect(installed.facts(ID)?.webhookToken).toBe(token);
    place(spec());
    expect(installed.facts(ID)?.webhookToken).toBeNull();
  });
});
