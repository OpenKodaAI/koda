import { screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { RemoteState } from '@/features/remote';
import type { RemoteStatus } from '@/services';
import words from '@/shared/i18n/locales/en.json';
import { setupSection } from '../sections/settings-test';
import { TailscaleStep } from './TailscaleStep';

/** `test/i18n/tailscale-problems.test.ts` holds them to the ones of the Core. */
const REASONS = Object.keys(words.refused.remote.tailscale_unavailable);
const withReason = (params: Record<string, string>): RemoteStatus => ({
  enabled: true,
  state: 'error',
  reach: 'tailscale',
  port: 7_319,
  urls: [],
  keepAwake: false,
  deviceLifetimeDays: null,
  connections: 0,
  error: { key: 'remote.tailscale_unavailable', params },
});

it.each(['en', 'pt-BR'] as const)(
  'L24 AC 41: each problem has its own sentence (%s)',
  async (locale) => {
    const h = await setupSection({}, locale);
    const said = new Set<string>();
    for (const reason of [...REASONS, 'not-a-reason']) {
      const { unmount } = h.show(<RemoteState status={withReason({ reason })} />);
      said.add(screen.getByRole('alert').textContent ?? '');
      unmount();
    }
    expect(said.size).toBe(REASONS.length + 1);
  },
);

it('opens only a page of Tailscale', async () => {
  const h = await setupSection();
  for (const url of ['https://tailscale.com.evil.example/f', 'http://login.tailscale.com/f', 'x']) {
    const { unmount } = h.show(
      <TailscaleStep status={withReason({ reason: 'https_disabled', url })} />,
    );
    expect(screen.getByRole('link')).toHaveAttribute(
      'href',
      'https://console.tailscale.com/admin/dns',
    );
    unmount();
  }
});

it('does not say that Koda goes on by itself after a Funnel', async () => {
  const h = await setupSection();
  h.show(<TailscaleStep status={withReason({ reason: 'funnel' })} />);
  expect(screen.queryByText(/by itself/)).toBeNull();
  expect(screen.queryByRole('link')).toBeNull();
});
