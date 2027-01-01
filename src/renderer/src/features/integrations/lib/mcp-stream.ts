import type { OutputOf } from '@/services';

// L01 delivers contract-validated batches through the shared, untyped frame callback.
type StreamItem<T> =
  T extends AsyncIterator<infer F>
    ? Extract<F, { type: 'items' }> extends { items: (infer I)[] }
      ? I
      : never
    : never;
export type LogItem = StreamItem<OutputOf<'mcp.logs'>>;
export type AuthEvent = StreamItem<OutputOf<'mcp.authFlow'>>;
export type RuntimeEvent = StreamItem<OutputOf<'mcp.runtimeJob'>>;
