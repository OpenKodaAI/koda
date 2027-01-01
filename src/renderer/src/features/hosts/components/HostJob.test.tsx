import { render, screen } from '@testing-library/react';
import { beforeAll, expect, it, vi } from 'vitest';
import { fixtureId, createHarness } from '@/services/data/test-harness';
import type { HostJobProgress } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { initI18n } from '@/shared/i18n';
import { hostsFeature } from '..';
import { HostJob } from './HostJob';

beforeAll(async () => {
  await initI18n({ hosts: hostsFeature.locales }, 'en');
});

const show = (error: NonNullable<HostJobProgress['error']>) =>
  render(
    <HostJob
      jobId={fixtureId('job', 'one')}
      said={{ step: 'unpack', pct: null, done: true, error } as HostJobProgress}
      hear={vi.fn()}
      done="Ready."
    />,
  );

it('says why an installation failed, and falls back to the text of the error', () => {
  setDataLayerForTests(createHarness({ params: 'live=off' }).layer);
  const { unmount } = show({
    ...{ code: 'host.install_failed', params: { step: 'unpack', reason: 'library' } },
  });
  expect(screen.getByRole('alert')).toHaveTextContent(
    /^Failed at “Unpacking”. The host lacks a system library/,
  );
  unmount();
  show({ code: 'host.install_failed', params: { step: 'unpack', reason: 'something new' } });
  expect(screen.getByRole('alert')).toHaveTextContent(/The details name the step/);
});
