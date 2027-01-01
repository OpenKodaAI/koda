import { describe, expect, it } from 'vitest';
import { driverRig, settle } from './testing';

const FAR = { x: 500, y: 500 };
const PANEL = { x: 450, y: 450, width: 100, height: 100 };

/** The pointer is on its way for some looks, and `during` runs in the wait number `wait`. */
async function onItsWay(during: (rig: ReturnType<typeof driverRig>) => void, wait = 1) {
  let waits = 0;
  const rig: ReturnType<typeof driverRig> = driverRig({
    platform: 'darwin',
    wait: async () => {
      waits += 1;
      if (waits === wait) during(rig);
      await settle();
    },
  });
  rig.windows();
  await rig.ask({ op: 'open', backend: 'robotjs' });
  rig.state.late = 3;
  return rig;
}
const names = (rig: ReturnType<typeof driverRig>) => rig.calls.map(([name]) => name);
const FAILED = { ok: false, code: 'computer.driver_failed' };

const requests = {
  click: { op: 'click', at: FAR, button: 'left', count: 1 },
  down: { op: 'down', at: FAR, button: 'left' },
  up: { op: 'up', at: FAR, button: 'left' },
  scroll: { op: 'scroll', at: FAR, dx: 0, dy: 120 },
  drag: { op: 'drag', from: FAR, to: { x: 600, y: 600 } },
};

describe('a stop while the pointer is on its way', () => {
  const stops = {
    'the release of the Core': (rig: ReturnType<typeof driverRig>) =>
      rig.send({ id: 99, op: 'releaseAll' }),
    'the release of main': (rig: ReturnType<typeof driverRig>) =>
      rig.driver.fromMain({ type: 'releaseAll' }),
    'the end of the Core': (rig: ReturnType<typeof driverRig>) => rig.driver.coreGone(),
  };
  const cases = Object.entries(stops).flatMap(([name, stop]) =>
    Object.entries(requests).map(([op, request]) => ({ name, stop, op, request })),
  );

  it.each(cases)('sends nothing for `$op` after $name', async ({ stop, request }) => {
    const rig = await onItsWay(stop);
    expect(await rig.ask(request)).toMatchObject(FAILED);
    await settle();
    expect(names(rig)).toEqual(['move', 'releaseAll']);
  });

  it('lets a drag go once, and not again after the release', async () => {
    const rig = await onItsWay((it) => it.send({ id: 99, op: 'releaseAll' }), 6);
    expect(await rig.ask(requests.drag)).toMatchObject(FAILED);
    await settle();
    expect(names(rig)).toEqual(['move', 'down', 'dragTo', 'dragTo', 'releaseAll']);
  });
});

describe('a device that waits inside a character', () => {
  it('is told of the stop, and the last character is no success then', async () => {
    let stopping = false;
    const rig = driverRig();
    rig.windows();
    await rig.ask({ op: 'open', backend: 'robotjs' });
    rig.device.character = async (character, stopped) => {
      if (stopping) rig.send({ id: 99, op: 'releaseAll' });
      await settle();
      if (!stopped?.()) rig.calls.push(['character', character]);
    };
    expect(await rig.ask({ op: 'type', text: 'a', delayMs: 0 })).toMatchObject({ ok: true });
    stopping = true;
    expect(await rig.ask({ op: 'type', text: 'b', delayMs: 0 })).toMatchObject(FAILED);
    expect(rig.calls).toEqual([['character', 'a'], ['releaseAll']]);
  });
});

it('presses nothing when a window of Koda came under the pointer on its way', async () => {
  const rig = await onItsWay((it) => it.windows([PANEL]));
  expect(await rig.ask(requests.click)).toMatchObject({ ok: false, code: 'computer.self_target' });
  expect(names(rig)).toEqual(['move']);
});
