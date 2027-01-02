import { describe, expect, it } from 'vitest';
import { modeOfRun, type RunModeRow } from './run-mode';

/** L06 §5.8, L09 §5.1 (R5845): a change of the mode while a run is going. */

const row = (over: Partial<RunModeRow> = {}): RunModeRow => ({
  session_id: 'ses_1',
  agent_id: 'agt_1',
  run_mode: 'ask',
  runtime: 'native',
  host_id: null,
  unattended: 0,
  initiating_principal: 'local-desktop',
  ...over,
});
const yes = () => true;
const no = () => false;

describe('L09 AC 87: modeOfRun', () => {
  it('follows a lower mode in every run', () => {
    for (const over of [{}, { unattended: 1 }, { runtime: 'codex' }, { host_id: 'hst_1' }])
      expect(modeOfRun(row(over), 'full-access', 'ask', no)).toBe('ask');
  });

  it('follows a wider mode in a run that a person here waits for', () => {
    expect(modeOfRun(row(), 'ask', 'auto-edit', no)).toBe('auto-edit');
    expect(modeOfRun(row(), 'ask', 'full-access', no)).toBe('full-access');
  });

  it('keeps the mode of a plan, of a run that nobody here waits for and of one on a host', () => {
    expect(modeOfRun(row(), 'plan', 'full-access', yes)).toBe('plan');
    for (const over of [
      { unattended: 1 },
      { unattended: null },
      { initiating_principal: 'device:dev_1' },
      { initiating_principal: null },
      { host_id: 'hst_1' },
    ])
      expect(modeOfRun(row(over), 'ask', 'full-access', yes)).toBe('ask');
  });

  it('answers a CLI as in Full access only once its weaknesses are accepted', () => {
    const codex = row({ runtime: 'codex' });
    expect(modeOfRun(codex, 'ask', 'full-access', yes)).toBe('full-access');
    expect(modeOfRun(codex, 'ask', 'full-access', no)).toBe('auto-edit');
    expect(modeOfRun(codex, 'auto-edit', 'full-access', no)).toBe('auto-edit');
    expect(modeOfRun(codex, 'ask', 'auto-edit', no)).toBe('auto-edit');
  });

  it('reads the chat alone when there is no run', () => {
    expect(modeOfRun(row({ run_mode: null }), null, 'full-access', no)).toBe('full-access');
  });
});
