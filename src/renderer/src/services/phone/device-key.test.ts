import { expect, it } from 'vitest';
import { testRandom } from '../transport/fake-core';
import { toBase64Url } from './bytes';
import { deviceStore, newDeviceKey } from './device-key';
import { memoryKeep } from './fake-keep';
import { nameAt, placeOf } from './place';

const device = () => ({
  key: newDeviceKey(testRandom),
  coreKey: new Uint8Array(32).fill(7),
  state: 'paired' as const,
});

it('L24 §5.4: keeps the key wrapped, and reads it back', async () => {
  const keep = memoryKeep();
  const store = deviceStore(keep, { id: 'A' });
  const mine = device();
  await store.write({ ...mine, deviceId: 'dev_1' });
  const row = keep.all.get('device') as { wrapped: ArrayBuffer; wrapKey: CryptoKey };
  expect(row.wrapKey.extractable).toBe(false);
  expect(toBase64Url(new Uint8Array(row.wrapped))).not.toContain(toBase64Url(mine.key.secretKey));
  expect(JSON.stringify(row)).not.toContain('secretKey');
  const back = await store.read();
  expect(back).toEqual({ ...mine, deviceId: 'dev_1' });
  await store.remove();
  expect(await store.read()).toBeUndefined();
});

it('L24 §5.8: a wrapped key that was moved to another room does not open', async () => {
  const keep = memoryKeep();
  await deviceStore(keep, { id: 'A' }).write(device());
  await expect(deviceStore(keep, { id: 'B' }).read()).rejects.toThrow();
});

it('L24 §5.8: a room is a place of its own on the origin of its relay', () => {
  const room = 'r'.repeat(43);
  const place = placeOf(new URL(`https://relay.test/r/${room}/pair`));
  expect(place).toEqual({
    id: room,
    origin: `https://relay.test/r/${room}/`,
    socketUrl: `wss://relay.test/r/${room}/rpc`,
  });
  expect(nameAt(place, 'phone')).toBe(`koda:${room}:phone`);
  expect(placeOf(new URL('https://koda.test:8443/pair'))).toEqual({
    id: 'https://koda.test:8443',
    origin: 'https://koda.test:8443',
    socketUrl: 'wss://koda.test:8443/rpc',
  });
});
