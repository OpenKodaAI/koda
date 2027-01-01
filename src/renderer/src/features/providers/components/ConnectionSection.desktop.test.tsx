import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KodaError } from '@koda/contracts/errors';
import type { Provider } from '@/domain';
import { TooltipProvider } from '@/design-system/primitives';
import { DataLayerProvider, readQuery, toProviderView } from '@/services';
import type * as TargetModule from '@/services/target';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness, withoutCapabilities, type Harness } from '@/services/data/test-harness';
import { ConnectionSection } from './ConnectionSection';

/**
 * A desktop Core without runtime support. Subscription stays disabled and Reveal goes to `secrets.reveal`, whose native confirm the
 * Core asks main for; a declined confirm (`rpc.cancelled`) leaves the mask and adds no error toast.
 */

vi.mock('@/services/target', async (original) => ({
  ...(await original<typeof TargetModule>()),
  KODA_TARGET: 'desktop',
}));
vi.mock('@/services/demo', () => ({ ON_MOCK_CORE: false }));

let harness: Harness;

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  harness = createHarness({
    target: 'desktop',
    params: 'live=off',
    client: withoutCapabilities('runtimes.list'),
  });
  setDataLayerForTests(harness.layer);
});

afterEach(() => {
  setDataLayerForTests(undefined);
  vi.useRealTimers();
});

const flush = () => act(() => vi.advanceTimersByTimeAsync(0));
const user = () => userEvent.setup({ advanceTimers: vi.advanceTimersByTime });

async function row(brand: Provider['brand']): Promise<Provider> {
  const rows = await readQuery('providers.list', {});
  const found = rows.find((item) => item.brand === brand);
  if (!found) throw new Error(`no ${brand} row`);
  return toProviderView(found);
}

function show(provider: Provider) {
  render(
    <DataLayerProvider layer={harness.layer}>
      <TooltipProvider delayDuration={0}>
        <MemoryRouter>
          <ConnectionSection provider={provider} />
        </MemoryRouter>
      </TooltipProvider>
    </DataLayerProvider>,
  );
}

describe('ConnectionSection on a real Core (desktop)', () => {
  it('L04 §9 item 5: Subscription is shown, disabled, as coming soon', async () => {
    show(await row('openai'));
    await flush();
    const subscription = screen.getByRole('radio', { name: /connection\.subscription/ });
    expect(subscription).toBeDisabled();
    expect(subscription).toHaveAccessibleName(/common:coming_soon/);
    await user().hover(subscription.parentElement as HTMLElement);
    expect(await screen.findByRole('tooltip')).toHaveTextContent('common:coming_soon');
    expect(screen.getByRole('radio', { name: /connection\.apiKey/ })).toHaveAttribute(
      'aria-checked',
      'true',
    );
  });

  it('a CLI connection keeps Switch account disabled when runtime management is unavailable', async () => {
    show(await row('anthropic'));
    await flush();
    expect(screen.getByText('connection.signedInPlan')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'connection.switchAccount' })).toBeDisabled();
  });

  it('L03 §5.3: Reveal asks secrets.reveal for the credential key; a declined confirm keeps the mask', async () => {
    const reveal = vi
      .spyOn(harness.core.client.secrets, 'reveal')
      .mockRejectedValueOnce(new KodaError('rpc.cancelled'));
    show(await row('openai'));
    await flush();
    await user().click(screen.getByRole('button', { name: 'connection.revealKey' }));
    await flush();
    expect(reveal).toHaveBeenCalledTimes(1);
    const [list] = harness.callsTo('secrets.list');
    expect(list?.input).toMatchObject({ ownerKind: 'provider' });
    expect(screen.getByLabelText('connection.apiKey').textContent).not.toMatch(/\w{32}/);
    // The data layer's one "Cancelled." notice; the card adds no error of its own.
    expect(harness.toasts).toEqual([{ key: 'rpc.cancelled' }]);
  });
});
