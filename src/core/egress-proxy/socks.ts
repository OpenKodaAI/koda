import { normaliseHost } from './http-head';
import type { ConnectionReader } from './reader';

/**
 * The SOCKS5 side of the listener (RFC 1928, username/password RFC 1929): `CONNECT` only, and
 * only after the `koda:<token>` credentials. Returns what the server needs to decide; the reply
 * bytes are built by `socksReply`.
 */

export type SocksOutcome =
  | { kind: 'connect'; token: string; host: string; port: number }
  | { kind: 'refused'; reply: Buffer | null };

const VERSION = 0x05;
const USER_PASS = 0x02;
const NO_METHOD = 0xff;

export async function readSocksRequest(
  reader: ConnectionReader,
  write: (bytes: Buffer) => void,
): Promise<SocksOutcome> {
  const greeting = await reader.bytes(2);
  if (!greeting || greeting[0] !== VERSION) return { kind: 'refused', reply: null };
  const methods = await reader.bytes(greeting[1] ?? 0);
  if (!methods || !methods.includes(USER_PASS)) {
    return { kind: 'refused', reply: Buffer.from([VERSION, NO_METHOD]) };
  }
  write(Buffer.from([VERSION, USER_PASS]));

  const authHead = await reader.bytes(2);
  if (!authHead || authHead[0] !== 0x01) return { kind: 'refused', reply: null };
  const user = await reader.bytes(authHead[1] ?? 0);
  const passLength = await reader.bytes(1);
  const pass = passLength ? await reader.bytes(passLength[0] ?? 0) : null;
  if (!user || !pass || user.toString('utf8') !== 'koda' || pass.length === 0) {
    return { kind: 'refused', reply: Buffer.from([0x01, 0x01]) };
  }
  write(Buffer.from([0x01, 0x00]));

  const request = await reader.bytes(4);
  if (!request || request[0] !== VERSION) return { kind: 'refused', reply: null };
  if (request[1] !== 0x01) return { kind: 'refused', reply: socksReply(0x07) };
  const host = await readAddress(reader, request[3] ?? 0);
  const portBytes = await reader.bytes(2);
  const name = host === null ? null : normaliseHost(host);
  if (name === null || !portBytes) return { kind: 'refused', reply: socksReply(0x08) };
  const port = portBytes.readUInt16BE(0);
  if (port === 0) return { kind: 'refused', reply: socksReply(0x08) };
  return { kind: 'connect', token: pass.toString('utf8'), host: name, port };
}

async function readAddress(reader: ConnectionReader, type: number): Promise<string | null> {
  if (type === 0x01) {
    const bytes = await reader.bytes(4);
    return bytes ? [...bytes].join('.') : null;
  }
  if (type === 0x03) {
    const length = await reader.bytes(1);
    const name = length ? await reader.bytes(length[0] ?? 0) : null;
    return name && name.length > 0 ? name.toString('latin1') : null;
  }
  if (type === 0x04) {
    const bytes = await reader.bytes(16);
    if (!bytes) return null;
    const groups: string[] = [];
    for (let i = 0; i < 16; i += 2) groups.push(bytes.readUInt16BE(i).toString(16));
    return groups.join(':');
  }
  return null;
}

/** `0x00` succeeded, `0x02` not allowed by ruleset, `0x05` refused, `0x07`/`0x08` unsupported. */
export function socksReply(code: number): Buffer {
  return Buffer.from([VERSION, code, 0x00, 0x01, 0, 0, 0, 0, 0, 0]);
}
