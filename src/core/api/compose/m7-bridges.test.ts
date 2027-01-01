import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture, turn } from './m4-fixture';
import { done } from './m4-proposal-fixture';
import { chatDesk, type VendorId } from './m7-bridge-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));
const VENDORS: VendorId[] = ['telegram', 'discord', 'whatsapp'];
const says = (text: string) => turn([{ text }]);

it.each(VENDORS)(
  'L18 AC 29: %s starts nothing for a stranger, and works for whoever wrote the code',
  async (vendor) => {
    const d = await chatDesk(vendor, desktop);
    const { agent } = await d.t.chat('Rune');
    await d.bind(agent.id);
    await d.until(() => d.peer.vendor === 'whatsapp' || d.peer.open() === 1);

    await d.write('7', 'Hello?');
    expect(d.runs()).toEqual([]);
    expect(d.dropped()).toEqual({ unpaired: 1 });
    expect(d.said()).toEqual([]);

    await d.write('7', '/pair WRONG234');
    expect(d.pairings()).toEqual([]);
    await d.write('7', `/pair ${await d.code(true)}`);
    await d.until(() => d.said().length === 1);
    expect(d.said()).toEqual(['You can now talk to Rune here.']);
    expect(d.pairings()).toMatchObject([{ external_user_id: '7', is_owner: 1 }]);

    // A wrong code of a stranger is one more message without a pairing.
    expect(d.dropped()).toEqual({ unpaired: 2 });

    await d.t.load([says('Boats at nine.')]);
    await d.write('7', 'When do the boats go?');
    await d.answered(1);
    expect(d.runs()).toMatchObject([{ status: 'completed', instruction_source: 'owner' }]);
    expect(d.said().at(-1)).toBe('Boats at nine.');

    await d.change(agent.id, { permissions: { audience: 'anyone' } });
    await d.write('8', `/pair ${await d.code(false)}`);
    await d.t.load([done]);
    await d.write('8', 'And the trains?');
    await d.answered(2);
    expect(d.runs()[1]).toMatchObject({ status: 'completed', instruction_source: 'external' });
    expect(d.dropped()).toEqual({ unpaired: 2 });
  },
);

it('L18 §5.10: speaks to a chat in the language of the app', async () => {
  const d = await chatDesk('telegram', desktop);
  const { agent } = await d.t.chat('Rune');
  await d.t.client.settings.set({ key: 'locale', value: 'pt-BR' });
  await d.bind(agent.id);
  await d.until(() => d.peer.open() === 1);
  await d.write('7', `/pair ${await d.code(true)}`);
  await d.until(() => d.said().length === 1);
  expect(d.said()).toEqual(['Agora você pode falar com Rune por aqui.']);
});
