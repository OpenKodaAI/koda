import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { expect, it } from 'vitest';
import type { AutonomousHost, Fault } from '../../../../test/fixtures/m7-autonomous-host';
import { teamDesktop } from './m7-channels-fixture';
import { watchedDesktop } from './m7-host-events-fixture';
import { hostDesktop, HOUR } from './m7-host-fixture';
import { hooked } from './m7-host-webhook-fixture';

/**
 * The hand-over of an automation, stopped at each step of L24b §5.28 on both sides (L18 §5.13.3).
 * The link is lost there, both processes are killed, and time goes on before they meet again.
 */

const MINUTE = 60_000;
const provider = () => startFakeProviderServer([...defaultRoutes]);

/** One kind of trigger: something happens, and what fired for it on either side. */
interface Fires {
  id: string;
  host: AutonomousHost;
  restart(): Promise<void>;
  install(id: string): Promise<unknown>;
  uninstall(id: string): Promise<unknown>;
  live(): Promise<void>;
  runs(id?: string): { origin: string; dup_of_run_id: string | null; trigger_ref: string | null }[];
  firedHere(id: string): string[];
  fired(): string[];
  expected(): string[];
}

const kinds: Record<string, () => Promise<Fires>> = {
  async schedule() {
    const d = await hostDesktop(teamDesktop(provider));
    const id = await d.schedule(await d.agent('Ada'));
    const from = Math.floor(d.t.clock.now() / HOUR);
    return {
      ...d,
      id,
      restart: () => d.t.restart(true),
      live: () => d.together(HOUR),
      fired: () => [...d.firedHere(id), ...d.host.core.fired(id)],
      expected: () =>
        Array.from(
          { length: Math.floor(d.t.clock.now() / HOUR) - from },
          (_, i) => `s:${String((from + i + 1) * HOUR)}`,
        ),
    };
  },
  async event() {
    const d = await watchedDesktop(provider);
    const ada = await d.agent('Ada');
    const id = await d.on('issue.created', ada);
    await d.together(3 * MINUTE, MINUTE);
    let made = 0;
    return {
      ...d,
      id,
      restart: () => d.t.restart(true),
      async live() {
        d.api.add((made += 1));
        await d.together(3 * MINUTE, MINUTE);
      },
      fired: () => [...d.firedHere(id), ...d.host.core.fired(id)],
      expected: () =>
        Array.from({ length: made }, (_, i) => `e:linear:issue:i${String(i + 1)}:created`),
    };
  },
  async webhook() {
    const d = await hooked(provider);
    const { id, host } = d;
    let made = 0;
    const accepted: string[] = [];
    return {
      ...d,
      restart: () => d.t.restart(true),
      async live() {
        const delivery = `d${String((made += 1))}`;
        for (const send of [d.send, d.post, d.send, d.post])
          if ((await send(delivery)).status === 202) accepted.push(delivery);
        await d.together(2 * MINUTE, MINUTE);
      },
      // Its key is the delivery, which the sender counted.
      fired: () => [...d.firedHere(id), ...host.core.fired(id)].map((_, i) => accepted[i] ?? '?'),
      expected: () => [...new Set(accepted)],
    };
  },
};

const steps: Fault[] = ['sent', 'applied', 'answer', 'answered', 'runs'];
it.each(Object.keys(kinds).flatMap((kind) => steps.map((step) => [kind, step] as const)))(
  'L18 AC 39: one %s fires once when both sides stop at "%s" of three hand-overs',
  async (kind, step) => {
    const d = await (kinds[kind] as () => Promise<Fires>)();
    const { id, host } = d;
    async function stopped() {
      host.state.fault = step;
      await expect(host.link()).rejects.toThrow(step);
      await d.restart();
      await host.core.restart();
    }
    for (let cycle = 0; cycle < 3; cycle += 1) {
      await d.live();
      await d.install(id);
      await stopped();
      await d.live();
      await host.link();
      await d.live();
      host.cut();
      await d.live();
      await d.uninstall(id);
      await stopped();
      await d.live();
      await host.link();
    }
    await d.live();
    expect(d.fired().sort()).toEqual(d.expected().sort());
    expect(host.core.fired(id).length).toBeGreaterThan(5);
  },
  90_000,
);

it.each(['schedule', 'event'])(
  'L18 AC 39: one %s that is taken over three times fires once here, and a double is told',
  async (kind) => {
    const d = await (kinds[kind] as () => Promise<Fires>)();
    const { id, host } = d;
    for (let cycle = 0; cycle < 3; cycle += 1) {
      await d.live();
      await d.install(id);
      await host.link();
      await d.live();
      host.cut();
      await d.live();
      host.work().takeOver(id);
      await d.restart();
      // Both sides fire now, which is what the person accepted.
      await d.live();
      await host.core.restart();
      await d.live();
      await host.link();
    }
    await d.live();
    const [here, there] = [d.firedHere(id), host.core.fired(id)];
    expect(new Set(here).size).toBe(here.length);
    expect(new Set(there).size).toBe(there.length);
    expect([...new Set([...here, ...there])].sort()).toEqual(d.expected().sort());
    const doubles = here.filter((key) => there.includes(key));
    expect(doubles.length).toBeGreaterThan(2);
    const told = d.runs(id).filter((run) => run.dup_of_run_id !== null);
    expect(told).toHaveLength(doubles.length);
    expect(told.every(({ origin }) => origin === 'host')).toBe(true);
  },
  60_000,
);
