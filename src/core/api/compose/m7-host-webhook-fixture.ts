import { createHmac } from 'node:crypto';
import { expect } from 'vitest';
import { POLL } from './m4-fixture';
import { teamDesktop } from './m7-channels-fixture';
import { freePort } from './m7-events-fixture';
import { hostDesktop } from './m7-host-fixture';

/** A webhook automation with both of its addresses: the one here, and the one of the host. */

export async function hooked(start: Parameters<typeof teamDesktop>[0], skew = 0) {
  const d = await hostDesktop(teamDesktop(start), { skew });
  const { t, host } = d;
  // The port of the setting is shared by every test that runs now, and a listener goes back to it.
  await t.client.settings.set({ key: 'automations.webhookPort', value: await freePort() });
  const ada = await d.agent('Ada');
  const { value } = await t.client.automations.create({
    name: 'Hook',
    agentId: ada as never,
    prompt: 'Read {{event}}',
    trigger: { kind: 'webhook' },
    destination: { kind: 'none', label: '' },
    maxRunsPerHour: 200,
  } as never);
  t.dialogs.confirmed = true;
  const { value: revealed } = await t.client.automations.revealWebhookSecret({ id: value.id });
  const address = async () => {
    const { webhook } = await t.client.automations.get({ id: value.id });
    return webhook?.url ?? '';
  };
  await expect.poll(address, POLL).toMatch(/^http:/);
  const url = await address();
  /** The address of this computer. */
  async function send(delivery: string, body: object = { delivery }) {
    const text = JSON.stringify(body);
    const at = String(Math.floor(t.clock.now() / 1000));
    const v1 = createHmac('sha256', revealed.secret).update(`${at}.${text}`).digest('hex');
    // eslint-disable-next-line no-restricted-globals -- the test is the sender outside of Koda
    const answer = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'koda-signature': `t=${at},v1=${v1}`,
        'koda-delivery': delivery,
      },
      body: text,
    });
    return { status: answer.status, body: (await answer.json().catch(() => null)) as unknown };
  }
  return {
    ...d,
    id: value.id,
    send,
    post: (delivery: string) => host.core.post(value.id, delivery),
  };
}
