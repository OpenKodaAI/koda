import { useIntegrations } from './store';
import { fixtureId } from '@/services/data/test-harness';
import { deepLinkTarget } from './lib/deep-link';
import type { Integration } from '@/domain';

describe('integration UI state', () => {
  beforeEach(() => useIntegrations.setState(useIntegrations.getInitialState()));
  it('L30 AC 20: owns just drawer, connect, log and prefill state', () => {
    const state = useIntegrations.getState();
    expect(
      Object.keys(state)
        .filter((key) => typeof state[key as keyof typeof state] !== 'function')
        .sort(),
    ).toEqual([
      'connectId',
      'connectMode',
      'direct',
      'drawerId',
      'focusAccountId',
      'logId',
      'mcpDialogOpen',
      'mcpPrefill',
    ]);
    state.openDrawer('github', 'acc_work');
    state.openLog('mcp_local');
    state.setMcpDialogOpen(true, 'example');
    expect(useIntegrations.getState()).toMatchObject({
      drawerId: 'github',
      focusAccountId: 'acc_work',
      logId: 'mcp_local',
      mcpPrefill: 'example',
    });
    state.openDrawer(null);
    state.setMcpDialogOpen(false);
    expect(useIntegrations.getState()).toMatchObject({
      drawerId: null,
      focusAccountId: null,
      mcpPrefill: '',
    });
  });
  it('L16 AC 4: retains the exact reconnect account without carrying it into another flow', () => {
    const { openConnect } = useIntegrations.getState();
    openConnect('github', { kind: 'reconnect', accountId: 'acc_work' });
    expect(useIntegrations.getState().connectMode).toEqual({
      kind: 'reconnect',
      accountId: 'acc_work',
    });
    openConnect('github', { kind: 'add' });
    expect(useIntegrations.getState().connectMode).toEqual({ kind: 'add' });
    openConnect('linear');
    expect(useIntegrations.getState().connectMode).toEqual({ kind: 'new' });
  });
  it('L16 AC 2: web profile links resolve to the Core identity', () => {
    const accountId = fixtureId('acc', 'gh-acme');
    const rows = [{ id: 'github', accounts: [{ id: accountId }] }] as unknown as Integration[];
    expect(deepLinkTarget(rows, 'github', 'gh-acme')?.kind).toBe('drawer');
    expect(deepLinkTarget(rows, 'github', accountId)).toEqual({
      kind: 'drawer',
      integrationId: 'github',
      accountId,
    });
  });
});
