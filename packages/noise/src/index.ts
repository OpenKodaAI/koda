/** The handshake and the messages between a device and a Core (L24 §5.5). Runs in Node and a page. */
export { MAX_MESSAGE, NoiseError, REKEY_AFTER } from './cipher';
export {
  Initiator,
  KEY_BYTES,
  PROTOCOL_NAME,
  Responder,
  keyPairFrom,
  newKeyPair,
  type HandshakeOptions,
  type KeyPair,
  type RandomBytes,
} from './handshake';
export { sasOf } from './sas';
export { TEXT_BYTES, Transport, type TransportLimits } from './transport';
