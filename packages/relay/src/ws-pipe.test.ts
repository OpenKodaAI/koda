import { EventEmitter } from 'node:events';
import { connect } from 'node:net';
import { expect, it } from 'vitest';
import type { WebSocket } from 'ws';
import { createLog } from './log';
import { startRelay } from './server';
import { ROOM, fakeClock } from './testing';
import { wsPipe } from './ws-pipe';

function rig() {
  const clock = fakeClock();
  const calls: string[] = [];
  const ws = Object.assign(new EventEmitter(), {
    bufferedAmount: 0,
    ping: () => calls.push('ping'),
    terminate: () => calls.push('terminate'),
    pause: () => calls.push('pause'),
    resume: () => calls.push('resume'),
    close: (code: number) => calls.push(`close ${code.toString()}`),
    send: () => calls.push('send'),
  });
  const { pipe, listen } = wsPipe(ws as unknown as WebSocket, clock);
  const heard: unknown[] = [];
  listen({ message: (data) => heard.push(data), closed: () => heard.push('closed') });
  return { clock, calls, ws, pipe, heard };
}

it('asks every 25 s and cuts a socket that says nothing for 60 s', () => {
  const { clock, calls, ws } = rig();
  clock.pass(24_999);
  expect(calls).toEqual([]);
  clock.pass(1);
  expect(calls).toEqual(['ping']);
  ws.emit('pong');
  clock.pass(59_999);
  expect(calls).toEqual(['ping', 'ping', 'ping']);
  clock.pass(1);
  expect(calls.at(-1)).toBe('terminate');
});

it('does not count the time in which it did not read', () => {
  const { clock, calls, pipe } = rig();
  pipe.pause();
  clock.pass(200_000);
  pipe.resume();
  clock.pass(59_999);
  expect(calls).not.toContain('terminate');
  clock.pass(1);
  expect(calls).toContain('terminate');
});

it('is quiet after a close, and cuts who does not answer it', () => {
  const { clock, calls, ws, pipe, heard } = rig();
  ws.emit('message', Buffer.from('a'), false);
  pipe.close(4401);
  pipe.close(1000);
  pipe.send('late');
  ws.emit('message', Buffer.from('b'), false);
  expect(calls).toEqual(['resume', 'close 4401']);
  clock.pass(500);
  expect(calls.at(-1)).toBe('terminate');
  ws.emit('close', 4401);
  expect(heard).toEqual(['a']);
  expect(clock.timers).toBe(0);
});

it('cuts a connection that does not say what it wants within five seconds', async () => {
  const clock = fakeClock();
  const relay = await startRelay({
    host: '127.0.0.1',
    port: 0,
    rooms: [ROOM],
    shell: { file: () => undefined, files: 0 },
    clock,
    log: createLog(clock, () => undefined),
  });
  const state = { closed: false };
  const socket = connect(relay.port, '127.0.0.1').on('close', () => (state.closed = true));
  await expect.poll(() => clock.timers).toBe(1);
  clock.pass(4_999);
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(state.closed).toBe(false);
  clock.pass(1);
  await expect.poll(() => state.closed).toBe(true);
  socket.destroy();
  const closing = relay.close();
  await expect.poll(() => clock.timers).toBe(1);
  clock.pass(100);
  await closing;
});
