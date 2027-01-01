import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { it, expect, vi } from 'vitest';
import { KodaError } from '@koda/contracts/errors';
import type { PermissionMode } from '@/domain';
import { RuntimeGuarantee } from './RuntimeGuarantee';
import { usePermissionGate } from './use-permission-gate';
import { result, runtimeScreen } from './runtime-test';

const target = {
  agentId: 'agt_01JABCDEFG0123456789ABCDEF',
  sessionId: 'ses_01JABCDEFG0123456789ABCDEF',
} as const;
const rows = [
  { guardrail: 'scope', level: 'N', noteKey: null },
  { guardrail: 'egress', level: 'A', noteKey: null },
];
const view = {
  agentId: target.agentId,
  runtime: 'codex',
  target: 'local',
  guarantee: 'partial',
  rows,
  external: { ackRequired: true, unenforced: [rows[0]] },
  fullAccess: {
    ackRequired: true,
    ackVersion: 4,
    uncovered: [{ key: 'scope', letter: 'N' }],
    unenforced: rows,
  },
};
const modes = { permissionModes: ['ask', 'plan', 'full-access'] };

function Gate({
  change,
  dirty = false,
}: {
  change: (mode: PermissionMode) => void;
  dirty?: boolean;
}) {
  const gate = usePermissionGate(target, 'ask', change, dirty);
  return (
    <>
      <RuntimeGuarantee policy={gate.policy} />
      <button disabled={!!gate.reason('full-access')} onClick={() => gate.choose('full-access')}>
        full
      </button>
      <button disabled={!!gate.reason('auto-edit')} onClick={() => gate.choose('auto-edit')}>
        auto
      </button>
      {gate.dialog}
    </>
  );
}
it('L05 AC 10, 31: review uncovered rows only and send precisely that session, version and acknowledgement', async () => {
  const ack = vi.fn(() => result({ ackId: 'fac_example' }));
  const caps = vi.fn(() => modes);
  const h = runtimeScreen({
    'guardrails.enforcement': () => view,
    'runtimes.capabilities': caps,
    'runtimes.acknowledgeFullAccess': ack,
  });
  const change = vi.fn();
  h.show(<Gate change={change} />);
  const full = screen.getByText('full');
  await waitFor(() => expect(full).toBeEnabled());
  expect(caps).toHaveBeenCalledWith(target);
  expect(screen.getByText('auto')).toBeDisabled();
  fireEvent.click(full);
  let dialog = within(screen.getByRole('dialog'));
  expect(dialog.getByText(/project folder/)).toBeVisible();
  expect(dialog.queryByText(/network/)).toBeNull();
  fireEvent.click(dialog.getByRole('button', { name: /Keep/ }));
  expect(ack).not.toHaveBeenCalled();
  fireEvent.click(full);
  dialog = within(screen.getByRole('dialog'));
  fireEvent.click(dialog.getByRole('button', { name: 'Use full access' }));
  await waitFor(() => expect(change).toHaveBeenCalledWith('full-access'));
  expect(ack).toHaveBeenCalledWith(
    expect.objectContaining({ target, rows: view.fullAccess.uncovered, ackVersion: 4 }),
  );
});
it('L05 AC 31: a stale review refreshes the changed rows, never applies or replays the prior decision', async () => {
  const drift = {
    ...view,
    fullAccess: { ...view.fullAccess, ackVersion: 5, uncovered: [{ key: 'egress', letter: 'N' }] },
  };
  const enforcement = vi.fn().mockReturnValueOnce(view).mockReturnValue(drift);
  const ack = vi
    .fn()
    .mockRejectedValueOnce(new KodaError('runtime.ack_stale'))
    .mockReturnValue(result({ ackId: 'fac_example' }));
  const h = runtimeScreen({
    'guardrails.enforcement': enforcement,
    'runtimes.capabilities': () => modes,
    'runtimes.acknowledgeFullAccess': ack,
  });
  const change = vi.fn();
  h.show(<Gate change={change} />);
  await waitFor(() => expect(screen.getByText('full')).toBeEnabled());
  fireEvent.click(screen.getByText('full'));
  fireEvent.click(screen.getByText('Use full access'));
  await screen.findByText(/network/);
  expect(change).not.toHaveBeenCalled();
  expect(ack).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(screen.getByText('Use full access').closest('button')).toBeEnabled());
  fireEvent.click(screen.getByText('Use full access'));
  await waitFor(() => expect(change).toHaveBeenCalledWith('full-access'));
  expect(ack).toHaveBeenLastCalledWith(
    expect.objectContaining({ target, ackVersion: 5, rows: drift.fullAccess.uncovered }),
  );
});
it.each([
  { dirty: true, view },
  { dirty: false, view: { ...view, fullAccess: { ...view.fullAccess, ackVersion: undefined } } },
  { dirty: false, view: { ...view, agentId: 'agt_other' } },
])(
  'L05 AC 21, 31: refuse widening on a changed or incomplete target',
  async ({ dirty, view: entry }) => {
    const h = runtimeScreen({
      'guardrails.enforcement': () => entry,
      'runtimes.capabilities': () => modes,
    });
    h.show(<Gate change={vi.fn()} dirty={dirty} />);
    await waitFor(() =>
      expect(h.layer.cache.entry('guardrails.enforcement', target).status).toEqual('ready'),
    );
    expect(screen.getByText('full')).toBeDisabled();
  },
);
it('L09 AC 34: full native mediation needs no CLI approval', async () => {
  const native = {
    ...view,
    runtime: 'native',
    guarantee: 'full',
    fullAccess: { ackRequired: false, unenforced: [] },
  };
  const h = runtimeScreen({ 'guardrails.enforcement': () => native });
  const change = vi.fn();
  h.show(<Gate change={change} />);
  await waitFor(() => expect(screen.getByText('full')).toBeEnabled());
  fireEvent.click(screen.getByText('full'));
  expect(change).toHaveBeenCalledWith('full-access');
  expect(h.callsTo('runtimes.acknowledgeFullAccess')).toHaveLength(0);
});

it('L05 AC 31: a reply for a closed session cannot change the next permission selection', async () => {
  let finish!: () => void;
  const complete = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const ack = vi.fn(async () => {
    await complete;
    return result({ ackId: 'fac_delayed' });
  });
  const h = runtimeScreen({
    'guardrails.enforcement': () => view,
    'runtimes.capabilities': () => modes,
    'runtimes.acknowledgeFullAccess': ack,
  });
  const change = vi.fn();
  const screenView = h.show(<Gate change={change} />);
  await waitFor(() => expect(screen.getByText('full')).toBeEnabled());
  fireEvent.click(screen.getByText('full'));
  fireEvent.click(screen.getByText('Use full access'));
  await waitFor(() => expect(ack).toHaveBeenCalledTimes(1));
  screenView.unmount();
  await act(async () => {
    finish();
    await complete;
  });
  expect(change).not.toHaveBeenCalled();
});
it.each(['desktop', 'pwa'] as const)(
  'L09 AC 51: a covering grant needs no repeat but cannot widen on a device (%s)',
  async (targetType) => {
    const covered = {
      ...view,
      fullAccess: { ...view.fullAccess, ackRequired: false, uncovered: [] },
    };
    const h = runtimeScreen(
      { 'guardrails.enforcement': () => covered, 'runtimes.capabilities': () => modes },
      'en',
      targetType,
    );
    const change = vi.fn();
    h.show(<Gate change={change} />);
    await waitFor(() =>
      expect(h.layer.cache.entry('runtimes.capabilities', target).status).toBe('ready'),
    );
    const full = screen.getByText('full');
    if (targetType === 'pwa') expect(full).toBeDisabled();
    else expect(full).toBeEnabled();
    fireEvent.click(full);
    expect(change).toHaveBeenCalledTimes(targetType === 'pwa' ? 0 : 1);
    expect(h.callsTo('runtimes.acknowledgeFullAccess')).toHaveLength(0);
  },
);
