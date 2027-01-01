import { fireEvent, screen } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { useToasts } from '@/design-system/primitives';
import type { TriggerInput } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { fixtureId, mockUlid } from '@/services/data/test-harness';
import { initI18n } from '@/shared/i18n';
import { advance, mountScreen } from '@/testing/mount-screen';
import { AutomationDetailPage } from './components/AutomationDetailPage';
import en from './i18n/en.json';
import ptBR from './i18n/pt-BR.json';

initI18n({ automations: { en, 'pt-BR': ptBR } }, 'en');
beforeAll(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
afterAll(() => vi.useRealTimers());
afterEach(() => {
  setDataLayerForTests(undefined);
  useToasts.getState().dismiss();
});

const id = fixtureId('aut', 'auto-1') as `aut_${string}`;
let keys = 0;

async function open(trigger?: TriggerInput) {
  const harness = await mountScreen(<AutomationDetailPage />, {
    at: `/automations/${id}`,
    route: '/automations/:automationId',
  });
  /** What another window saves. */
  const elsewhere = async (patch: { trigger: TriggerInput }) => {
    await harness.core.client.automations.update({
      id,
      patch,
      idempotencyKey: mockUlid(8_000 + ++keys),
    });
    await advance(1_000);
  };
  if (trigger) await elsewhere({ trigger });
  harness.calls.length = 0;
  return {
    elsewhere,
    /** What this window sent. */
    patches: () =>
      harness
        .callsTo('automations.update')
        .map((call) => (call.input as { patch: Record<string, unknown> }).patch),
  };
}
const type = (label: RegExp | string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const save = async () => {
  fireEvent.click(screen.getByRole('button', { name: /Save changes/ }));
  await advance(1_500);
};

const schedule = { kind: 'schedule', label: 'Daily', cron: '0 6 * * *', tz: 'UTC' } as const;
const webhook = { kind: 'webhook', label: 'Webhook', scheme: 'koda', overlap: 'queue' } as const;

describe('L18 §9: the editor of an automation', () => {
  it('keeps what is typed while a save is on its way', async () => {
    const { patches } = await open();
    fireEvent.click(screen.getByRole('button', { name: 'Advanced' }));
    type('Name', 'Renamed');
    fireEvent.click(screen.getByRole('button', { name: /Save changes/ }));
    type(/Description/, 'typed while saving');
    await advance(1_500);
    expect(screen.getByRole('heading', { name: 'Renamed' })).toBeInTheDocument();
    expect(screen.getByLabelText(/Description/)).toHaveValue('typed while saving');
    await save();
    expect(patches()).toEqual([{ name: 'Renamed' }, { description: 'typed while saving' }]);
  });

  it('L30 §5.4: shows the address of a webhook right after a save', async () => {
    await open(webhook);
    const address = (screen.getByLabelText('Webhook URL') as HTMLInputElement).value;
    type('Name', 'Renamed');
    fireEvent.click(screen.getByRole('button', { name: /Save changes/ }));
    for (let step = 0; step < 10; step += 1) {
      await advance(50);
      expect(screen.getByLabelText('Webhook URL')).toHaveValue(address);
    }
  });

  it('sends one field of a trigger over what another window saved', async () => {
    const { patches, elsewhere } = await open(webhook);
    type(/Filter/, 'action:opened');
    await elsewhere({ trigger: { ...webhook, overlap: 'skip' } });
    expect(screen.getByLabelText(/Filter/)).toHaveValue('action:opened');
    await save();
    expect(patches().at(-1)).toEqual({
      trigger: expect.objectContaining({ filter: 'action:opened', overlap: 'skip' }),
    });
  });

  it('says that the kind of the trigger changed and replaces it only on a second save', async () => {
    const { patches, elsewhere } = await open(webhook);
    type(/Filter/, 'action:opened');
    await elsewhere({ trigger: schedule });
    const before = patches().length;
    await save();
    expect(patches()).toHaveLength(before);
    expect(screen.getByText(/Another window changed what starts this/)).toBeInTheDocument();
    expect(screen.getByLabelText(/Filter/)).toHaveValue('action:opened');
    await save();
    expect(patches().at(-1)).toMatchObject({
      trigger: { kind: 'webhook', filter: 'action:opened' },
    });
    expect(screen.queryByText(/Another window changed/)).toBeNull();
  });

  it('shows the new trigger when the person discards theirs', async () => {
    const { elsewhere } = await open(webhook);
    type(/Filter/, 'action:opened');
    await elsewhere({ trigger: schedule });
    await save();
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    await advance(1_000);
    expect(screen.queryByLabelText(/Filter/)).toBeNull();
    expect(screen.queryByText(/Another window changed/)).toBeNull();
  });
});
