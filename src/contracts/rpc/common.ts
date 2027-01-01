/**
 * Shared RPC shapes (L00 §4.3, L01 §3.4): command input/result wrappers, pagination and stream
 * frames. Module contract files import from here, not from `./feed`.
 */
export {
  ChangeSeqSchema,
  CursorSchema,
  IdempotencyKeySchema,
  OkResultSchema,
  OkSchema,
  STREAM_LIMITS,
  StreamCursorSchema,
  StreamEndReasonSchema,
  StreamIdSchema,
  commandInput,
  commandResult,
  page,
  snapshotStreamFrame,
  streamFrame,
} from './feed';
