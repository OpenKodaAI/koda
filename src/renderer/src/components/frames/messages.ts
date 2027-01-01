interface Request {
  method: 'ui/initialize' | 'ui/notifications/size-changed' | 'ui/open-link' | 'tools/call';
  params: Record<string, unknown>;
  id?: string | number;
}
export interface FrameBridge {
  enabled: boolean;
  token: string;
  connectDomains: readonly string[];
  receive(message: Request, source: Window, gestureToken?: string): void;
  /** Only the host can supply a fresh, single-use gesture. */
  evidence?(value: string, at: unknown, source: Window): void;
  consumeGesture?(): string | undefined;
}
function record(input: unknown): input is Record<string, unknown> {
  return input !== null && typeof input === 'object' && !Array.isArray(input);
}
function jsonPrimitive(value: unknown) {
  return (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    Number.isFinite(value)
  );
}
// Structured cloning permits binary data and cycles that a JSON byte count would miss.
function withinLimit(input: unknown) {
  const seen = new Set<object>();
  try {
    const text = JSON.stringify(input, (_key: string, value: unknown) => {
      if (jsonPrimitive(value)) return value;
      if (!value || typeof value !== 'object' || seen.has(value)) throw new TypeError();
      if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype)
        throw new TypeError();
      seen.add(value);
      return value;
    });
    return text.length <= 262_144 && new TextEncoder().encode(text).length <= 262_144;
  } catch {
    return false;
  }
}
function envelope(bridge: FrameBridge, data: unknown) {
  if (
    !bridge.enabled ||
    !bridge.token ||
    !record(data) ||
    data.jsonrpc !== '2.0' ||
    data.frameToken !== bridge.token ||
    !withinLimit(data)
  )
    return;
  const { method, id, params } = data;
  if (!record(params) || (id !== undefined && typeof id !== 'string' && typeof id !== 'number'))
    return;
  return { method, id, params };
}
export function receiveMessage(bridge: FrameBridge, data: unknown, source: Window) {
  if (bridge.enabled && bridge.evidence && record(data) && typeof data.kodaGesture === 'string') {
    bridge.evidence(data.kodaGesture, data.at, source);
    return;
  }
  const message = envelope(bridge, data);
  if (!message) return;
  const { method, id, params } = message;
  switch (method) {
    case 'ui/initialize':
    case 'ui/notifications/size-changed':
    case 'ui/open-link':
      bridge.receive({ method, id, params }, source);
      return;
    case 'tools/call': {
      const gesture = bridge.consumeGesture?.();
      if (gesture) bridge.receive({ method, id, params }, source, gesture);
      else if (bridge.evidence && id !== undefined)
        source.postMessage(
          { jsonrpc: '2.0', id, error: { code: -32000, message: 'mcp.app_gesture_required' } },
          '*',
        );
      return;
    }
    default:
      if (id !== undefined)
        source.postMessage(
          { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } },
          '*',
        );
  }
}
