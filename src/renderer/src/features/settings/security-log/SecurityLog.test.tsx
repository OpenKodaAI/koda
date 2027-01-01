import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useToasts } from '@/design-system/primitives';
import { fixtureId } from '@/services/data/test-harness';
import { setupSection } from '../sections/settings-test';
import { SecurityLogGroup } from './SecurityLog';

describe('Settings → Privacy & data: the security log (L03 §5.12, §9, R5557)', () => {
  it('says what happened, who did it and to what, and never shows a bare id', async () => {
    const h = await setupSection();
    const { state } = h.core;
    const phone = (await h.client.remote.devices.list({}))[0]!;
    state.audit('folder.trusted', null, null, { path: '/srv/checkout', configFiles: [] });
    state.audit('secret.revealed', 'secret', null, { label: 'OpenAI key' });
    state.audit('host.core_installed', 'host', null, { hostId: fixtureId('hst', 'mac-mini') });
    state.audit('remote.device_revoked', 'device', phone.id, { deviceId: phone.id });
    state.audit('guardrail.denied', null, null, { toolName: 'shell' });
    state.auditLog[0]!.principal = `agent:${fixtureId('agt', 'nova')}`;
    h.show(<SecurityLogGroup />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open' }));
    const log = await screen.findByRole('dialog', { name: 'Security log' });
    const rows = await within(log).findAllByRole('listitem');
    await waitFor(() => expect(rows[0]).toHaveTextContent('Nova'));
    const text = rows.slice(0, 5).map((row) => row.textContent);
    expect(text[0]).toMatch(/An action was blocked.*Nova · shell/);
    expect(text[1]).toContain(`You · ${phone.name}`);
    await waitFor(() => expect(rows[2]).toHaveTextContent('You · mac-mini'));
    expect(text[3]).toMatch(/Secret shown on screen.*You · OpenAI key/);
    expect(text[4]).toMatch(/Folder trusted.*You · \/srv\/checkout/);
    expect(log.textContent).not.toMatch(/\b(agt|hst|dev|evt)_/);
  });

  it('saves every page of it as a table, with the details', async () => {
    const saved: Blob[] = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
      saved.push(blob as Blob);
      return 'blob:koda';
    });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockReturnValue();
    const h = await setupSection();
    for (let n = 1; n <= 130; n += 1)
      h.core.state.audit('secret.created', 'secret', null, { label: `Key ${n}` });
    const all = h.core.state.auditLog.length;
    h.show(<SecurityLogGroup />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open' }));
    const log = await screen.findByRole('dialog', { name: 'Security log' });
    fireEvent.click(await within(log).findByRole('button', { name: 'Export as CSV' }));
    await waitFor(() =>
      expect(useToasts.getState().toasts.at(-1)).toMatchObject({
        title: 'Exported koda-security-log.csv',
      }),
    );
    const lines = (await saved[0]!.text()).trimEnd().split('\r\n');
    expect(lines).toHaveLength(all + 1);
    expect(lines[0]).toBe('id,time,event,principal,entity_kind,entity_id,origin,details');
    expect(lines[1]).toContain('secret.created,local-desktop,secret,,,"{""label"":""Key 130""}"');
  });

  it('is not on a phone: the log is only for the computer of the Core', async () => {
    const h = await setupSection({ target: 'pwa' });
    h.show(<SecurityLogGroup />);
    expect(screen.queryByText('Security log')).toBeNull();
    expect(h.callsTo('audit.list')).toHaveLength(0);
  });
});
