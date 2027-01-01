import { Buffer } from 'node:buffer';

/** RPC messages are JSON. The pieces of a file are the only bytes on the link (L24b §3.2). */
export const LINK_SERIALIZERS = [
  {
    type: 120,
    condition: (value: unknown): value is Uint8Array => value instanceof Uint8Array,
    serialize: (value: Uint8Array) => Buffer.from(value).toString('base64'),
    // What is no text or no base64 becomes other bytes, and the schema or the digest refuses them.
    deserialize: (text: unknown) => new Uint8Array(Buffer.from(String(text), 'base64')),
  },
];
