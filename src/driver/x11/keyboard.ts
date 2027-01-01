import type { XConnection } from './connection';
import { readKeymap, type Keymap } from './keymap';
import { getKeyboardMapping } from './wire';

export async function readKeyboard(connection: XConnection): Promise<Keymap> {
  const { minKeycode, maxKeycode } = connection.setup;
  const count = maxKeycode - minKeycode + 1;
  const reply = await connection.ask(getKeyboardMapping(minKeycode, count));
  const symbols: number[] = [];
  for (let at = 32; at + 4 <= reply.length; at += 4) symbols.push(reply.readUInt32LE(at));
  return readKeymap(minKeycode, reply.readUInt8(1), symbols);
}
