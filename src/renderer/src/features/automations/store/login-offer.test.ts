import { afterEach, expect, it, vi } from 'vitest';
import { useToasts } from '@/design-system/primitives/toast-store';
import type { CoreAutomation } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness } from '@/services/data/test-harness';
import { initI18n } from '@/shared/i18n';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import { offerLaunchAtLogin } from './login-offer';

type Row = Pick<CoreAutomation, 'enabled' | 'trigger'>;
const row = (kind: string, enabled = true) => ({ enabled, trigger: { kind } }) as unknown as Row;

afterEach(() => setDataLayerForTests(undefined));

it('L26 §5.7: offers to launch at login once, for an enabled schedule, and turns it on when asked', async () => {
  initI18n({ automations: { en, 'pt-BR': ptBR } }, 'en');
  const harness = createHarness({ target: 'web', params: 'live=off' });
  setDataLayerForTests(harness.layer);
  const offers = () => useToasts.getState().toasts.filter(({ action }) => action);
  await offerLaunchAtLogin(row('webhook'));
  await offerLaunchAtLogin(row('schedule', false));
  expect(offers()).toHaveLength(0);
  await offerLaunchAtLogin(row('schedule'));
  expect(offers()).toHaveLength(1);
  offers()[0]?.action?.onClick();
  await vi.waitFor(() => expect(harness.callsTo('settings.set')).toHaveLength(1));
  expect(harness.callsTo('settings.set')[0]?.input).toMatchObject({
    key: 'launchAtLogin',
    value: true,
  });
  await offerLaunchAtLogin(row('schedule'));
  expect(offers()).toHaveLength(1);
});
