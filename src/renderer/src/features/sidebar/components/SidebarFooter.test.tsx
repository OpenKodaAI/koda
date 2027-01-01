import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/design-system/primitives';
import { DataLayerProvider } from '@/services';
import { createHarness, createMockCore, type Harness } from '@/services/data/test-harness';
import { SidebarFooter } from './SidebarFooter';

let harness: Harness;

function renderFooter() {
  return render(
    <DataLayerProvider layer={harness.layer}>
      <TooltipProvider>
        <MemoryRouter>
          <SidebarFooter />
        </MemoryRouter>
      </TooltipProvider>
    </DataLayerProvider>,
  );
}

/** The account; the gear next to it is the other button. */
const account = () => screen.getByRole('button', { name: /footer\.account/ });
const flush = () => act(() => vi.advanceTimersByTimeAsync(0));

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  harness = createHarness({ target: 'web' });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('user menu reads profile.get (L26 §5.3, §11)', () => {
  it('shows the profile name, and the email in the menu', async () => {
    const profile = await harness.core.client.profile.get({});
    renderFooter();
    await flush();
    expect(screen.getByText(profile.name)).toBeInTheDocument();
    if (!profile.email) return;
    // The address is in the menu, not on screen all day.
    expect(screen.queryByText(profile.email)).toBeNull();
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(account());
    expect(await screen.findByText(profile.email)).toBeInTheDocument();
  });

  it('L26 AC 26: shows the current local avatar and drops it on device lock', async () => {
    const core = createMockCore();
    const ref = 'koda-blob://blb_' + 'a'.repeat(64);
    core.state.profile = { ...core.state.profile, avatarUrl: ref };
    harness = createHarness({ target: 'desktop', core });
    const { container } = renderFooter();
    await flush();
    expect(container.querySelector('img')?.getAttribute('src')).toContain(ref);
    act(() => harness.layer.connection.setState('locked'));
    expect(container.querySelector('img')).toBeNull();
  });

  it('leaves the email line out when the profile has none', async () => {
    const core = createMockCore({ params: new URLSearchParams('live=off') });
    await core.client.profile.update({ email: null });
    harness = createHarness({ target: 'web', core });
    const profile = await harness.core.client.profile.get({});
    renderFooter();
    await flush();
    expect(screen.getByText(profile.name)).toBeInTheDocument();
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(account());
    await screen.findByRole('menuitem', { name: /footer\.quit/ });
    expect(screen.queryByText(/@/)).not.toBeInTheDocument();
  });

  it('offers Quit Koda instead of Sign out', async () => {
    const close = vi.spyOn(window, 'close').mockImplementation(() => {});
    renderFooter();
    await flush();
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(account());
    const quit = await screen.findByRole('menuitem', { name: /footer\.quit/ });
    expect(screen.queryByText(/signOut/)).not.toBeInTheDocument();
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(quit);
    expect(close).toHaveBeenCalledTimes(1);
    close.mockRestore();
  });

  it('L01 §5.5: on the desktop Quit Koda asks main through the bridge (macOS too)', async () => {
    const close = vi.spyOn(window, 'close').mockImplementation(() => {});
    const quit = vi.fn();
    window.koda = { platform: 'darwin', requestPort: () => {}, quit };
    try {
      renderFooter();
      await flush();
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      await user.click(account());
      await user.click(await screen.findByRole('menuitem', { name: /footer\.quit/ }));
      expect(quit).toHaveBeenCalledTimes(1);
      expect(close).not.toHaveBeenCalled();
    } finally {
      delete window.koda;
      close.mockRestore();
    }
  });
});
