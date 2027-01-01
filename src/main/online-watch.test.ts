import { expect, it } from 'vitest';
import { FakeMainClock } from './fake-core.test-support';
import { ONLINE_POLL_MS, createOnlineWatch } from './online-watch';

it('L01 §3.5: tells the Core each change of the network, and asks only while a window shows', () => {
  const clock = new FakeMainClock();
  const state = { online: true, visible: true, asked: 0 };
  const sent: boolean[] = [];
  const watch = createOnlineWatch({
    clock,
    online() {
      state.asked += 1;
      return state.online;
    },
    visible: () => state.visible,
    post: (online) => sent.push(online),
  });
  watch.check();
  expect(sent).toEqual([true]);
  clock.advance(ONLINE_POLL_MS * 3);
  expect(sent).toEqual([true]);
  state.online = false;
  clock.advance(ONLINE_POLL_MS);
  expect(sent).toEqual([true, false]);

  state.visible = false;
  clock.advance(ONLINE_POLL_MS);
  const asked = state.asked;
  clock.advance(ONLINE_POLL_MS * 100);
  expect(state.asked).toBe(asked);

  // The window shows again, or the computer woke, after the network came back.
  state.online = true;
  state.visible = true;
  watch.check();
  watch.check();
  expect(sent).toEqual([true, false, true]);
  clock.advance(ONLINE_POLL_MS);
  // Two events did not start two loops.
  expect(state.asked).toBe(asked + 3);
});
