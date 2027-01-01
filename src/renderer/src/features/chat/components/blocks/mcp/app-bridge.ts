import type { FrameBridge } from '@/components/frames';
import type { InputOf } from '@/services';
type Args = InputOf<'mcp.appToolCall'>['args'];
type Invoke = (name: string, args: Args, gesture: string) => Promise<unknown>;
interface Result {
  result?: unknown;
  error?: { code: number; message: string };
}
const random = () => crypto.randomUUID().replaceAll('-', '');
const version = '2026-01-26';
function details(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function toolName(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 128;
}
function supported({ protocolVersion, appInfo, appCapabilities }: Record<string, unknown>) {
  return (
    protocolVersion === version &&
    details(appInfo) &&
    typeof appInfo.name === 'string' &&
    typeof appInfo.version === 'string' &&
    details(appCapabilities)
  );
}
function link(value: unknown): value is string {
  if (
    typeof value !== 'string' ||
    value.length > 8192 ||
    !/^https?:\/\//i.test(value) ||
    !URL.canParse(value)
  )
    return false;
  const url = new URL(value);
  return !url.username && !url.password;
}
export function createAppBridge(
  connectDomains: string[],
  invoke: Invoke,
  review: (url: string, answer: (accepted: boolean) => void) => void,
  resize: (height: number) => void,
): FrameBridge {
  let challenge: string | undefined;
  let gesture: number | undefined;
  let initialized = false;
  const token = random();
  return {
    enabled: true,
    token,
    connectDomains,
    evidence(value, at, source) {
      if (!challenge && at === undefined && /^[0-9a-f]{32}$/.test(value)) {
        challenge = value;
        source.postMessage({ method: 'koda/frame', frameToken: token }, '*');
      } else if (challenge === value && typeof at === 'number' && Number.isSafeInteger(at))
        gesture = at;
    },
    consumeGesture() {
      const at = gesture;
      gesture = undefined;
      if (at === undefined) return;
      const age = Date.now() - at;
      if (age >= 0 && age <= 5000) return at + ':' + random();
      return;
    },
    receive({ id, method, params }, source, proof) {
      function reply(payload: Result) {
        if (id !== undefined) source.postMessage({ jsonrpc: '2.0', id, ...payload }, '*');
      }
      const invalid = () => reply({ error: { code: -32602, message: 'Invalid params' } });
      if (method === 'ui/initialize') {
        if (!challenge || initialized || id === undefined || !supported(params)) return invalid();
        initialized = true;
        return reply({
          result: {
            protocolVersion: version,
            hostInfo: { name: 'Koda MCP bridge', version },
            hostCapabilities: { openLinks: {}, serverTools: {} },
            hostContext: {},
          },
        });
      }
      if (!initialized) return invalid();
      if (method === 'ui/notifications/size-changed') {
        if (typeof params.height === 'number' && Number.isFinite(params.height))
          resize(Math.min(900, Math.max(100, Math.round(params.height))));
        return;
      }
      if (id === undefined) return;
      if (method === 'ui/open-link') {
        if (!link(params.url)) return invalid();
        return review(params.url, (accepted) => reply({ result: { isError: !accepted } }));
      }
      const args = params.arguments ?? {};
      if (!proof || !toolName(params.name) || !details(args)) return invalid();
      // The envelope has already excluded cycles and non-JSON values. Core validates the RPC again.
      void invoke(params.name, args as Args, proof).then(
        (result) => reply({ result }),
        () => reply({ error: { code: -32000, message: 'Tool call failed' } }),
      );
    },
  };
}
