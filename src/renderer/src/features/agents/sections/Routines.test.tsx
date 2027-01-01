import { fireEvent, screen, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { KodaError } from '@koda/contracts/errors';
import { automationsFeature } from '@/features/automations';
import { coreEntityId, type CoreRoutine } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { initI18n } from '@/shared/i18n';
import { advance, mountScreen, type MountOptions } from '@/testing/mount-screen';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import { RoutinesSection } from './RoutinesSection';

initI18n({ agents: { en, 'pt-BR': ptBR }, automations: automationsFeature.locales! }, 'en');

const NOVA = coreEntityId('agt', 'nova');

vi.mock('../store/draft-context', () => ({
  useDraft: (pick: (state: unknown) => unknown) =>
    pick({
      draft: {
        id: 'nova',
        coreId: NOVA,
        name: 'Nova',
        mascot: { seed: 's', shape: 'circle', hue: 'coral', accessory: 'none' },
      },
    }),
}));

type Rows = CoreRoutine[];
/** The first routine of the mock Core, with one fact changed. */
const first =
  (over: Partial<CoreRoutine> = {}) =>
  ([row]: Rows): Rows =>
    row ? [{ ...row, name: 'Digest', lastRunAt: undefined, ...over } as CoreRoutine] : [];

beforeAll(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
afterAll(() => vi.useRealTimers());
afterEach(() => setDataLayerForTests(undefined));

const open = (options: MountOptions = {}) => mountScreen(<RoutinesSection />, options);

describe('the routines of an agent', () => {
  it('runs one through the Core and shows no end that the Core did not tell', async () => {
    const harness = await open({ answers: { 'routines.list': first() } });
    expect(screen.getByText(/Never ran/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Run now' }));
    await advance(500);
    expect(harness.callsTo('automations.runNow')).toHaveLength(1);
    expect(screen.getByText(/Never ran/)).toBeInTheDocument();
  });

  it('says that the agent wrote it, and why it is paused', async () => {
    await open({
      answers: {
        'routines.list': first({ author: 'agent', enabled: false, pausedReason: 'failures' }),
      },
    });
    const card = screen.getByRole('article', { name: 'Digest' });
    expect(within(card).getByText(/Written by Nova/)).toBeInTheDocument();
    expect(within(card).getByRole('switch')).not.toBeChecked();
  });

  it('creates one with a command of its own and keeps the draft of a refused one', async () => {
    let refused = true;
    const harness = await open({
      answers: { 'routines.list': () => [] },
      refusal: (path) =>
        refused && path === 'routines.create' ? new KodaError('vault.locked') : undefined,
    });
    expect(screen.getByText('No routines yet')).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'New routine' })[0]!);
    await advance(400);
    const dialog = screen.getByRole('dialog');
    const save = () => within(dialog).getByRole('button', { name: 'Create routine' });
    fireEvent.click(save());
    await advance(100);
    expect(within(dialog).getByText('Give the routine a name.')).toBeInTheDocument();
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Digest' } });
    fireEvent.change(within(dialog).getByLabelText('Instruction'), {
      target: { value: 'Tell me what changed' },
    });
    fireEvent.click(save());
    await advance(600);
    expect(within(dialog).getByLabelText('Name')).toHaveValue('Digest');
    refused = false;
    fireEvent.click(save());
    await advance(1000);
    const input = harness.callsTo('routines.create').at(-1)?.input;
    expect(input).toMatchObject({ agentId: NOVA, name: 'Digest', prompt: 'Tell me what changed' });
    expect(input).not.toHaveProperty('destination');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('keeps what is typed while the save of a routine is on its way', async () => {
    const harness = await open();
    const card = screen.getByRole('article', { name: 'Morning digest' });
    const menu = within(card).getAllByRole('button').at(-1)!;
    fireEvent.keyDown(menu, { key: 'Enter' });
    await advance(300);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Edit' }));
    await advance(1_000);
    const dialog = screen.getByRole('dialog');
    const field = (name: string) => within(dialog).getByLabelText(name);
    const save = () => fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    fireEvent.change(field('Name'), { target: { value: 'Renamed' } });
    save();
    fireEvent.change(field('Instruction'), { target: { value: 'typed while saving' } });
    await advance(1_000);
    expect(field('Instruction')).toHaveValue('typed while saving');
    save();
    await advance(1_000);
    expect(
      harness.callsTo('routines.update').map((call) => (call.input as { patch: unknown }).patch),
    ).toEqual([{ name: 'Renamed' }, { prompt: 'typed while saving' }]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('is announced as coming soon by a Core without routines', async () => {
    await open({ missing: ['routines.list'] });
    expect(screen.queryByText('No routines yet')).toBeNull();
    expect(screen.getByRole('button', { name: 'New routine' })).toBeDisabled();
  });
});
