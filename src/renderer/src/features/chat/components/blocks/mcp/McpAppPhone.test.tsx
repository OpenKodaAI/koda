import { fireEvent, render, screen } from '@testing-library/react';
import { ARTIFACT_CSP, frameCsp } from '@koda/contracts/security/frame-csp';
import { SrcdocFrame } from '@/components/frames';
import { DataLayerProvider } from '@/services';
import { createHarness, wrapClient } from '@/services/data/test-harness';
import { setDataLayerForTests } from '@/services/data/runtime';
import { initI18n } from '@/shared/i18n';
import { McpAppBlock } from './McpAppBlock';

initI18n({}, 'en');
const HTML = '<main>page</main>';
const answer = () => ({ bytes: btoa(HTML), totalBytes: HTML.length, mime: 'text/html' });
const block = {
  type: 'mcp-app' as const,
  serverId: 'mcp_1',
  toolCallId: 'stp_1',
  frameBlobId: 'blb_' + 'a'.repeat(64),
  resourceUri: 'ui://widget',
  connectDomains: ['https://approved.test'],
};
/** What the frame page of the shell gets when it says that it is ready (L24 §5.12). */
function documentOf(frame: HTMLIFrameElement) {
  expect(frame.getAttribute('src')).toBe('./frame.html');
  const own = frame.contentWindow as Window;
  const heard = vi.spyOn(own, 'postMessage').mockImplementation(() => {});
  const ready = { source: own, origin: 'null', data: { kodaFrame: 'ready' } };
  fireEvent(window, new MessageEvent('message', ready));
  const { html } = heard.mock.calls[0]?.[0] as { html: string };
  heard.mockClear();
  return { own, heard, html };
}
/** The policy of the first element. It counts only when nothing comes before it. */
function policyOf(source: string): string | null {
  expect(source.startsWith('<meta http-equiv="Content-Security-Policy"')).toBe(true);
  const first = new DOMParser().parseFromString(source, 'text/html').head.firstElementChild;
  expect(first?.getAttribute('http-equiv')).toBe('Content-Security-Policy');
  return first?.getAttribute('content') ?? null;
}

let close: (() => void) | undefined;
afterEach(() => close?.());
function phone(apps: boolean) {
  const read = vi.fn(() => Promise.resolve(answer()));
  const call = vi.fn((_input: unknown) =>
    Promise.resolve({ value: { content: [] }, changeSeq: 0 }),
  );
  const h = createHarness({
    target: 'pwa',
    client(core) {
      core.state.settings.set('labs.mcpApps', apps);
      return wrapClient(core.client, (path, original) => {
        if (path === 'mcp.appAvailable') return () => Promise.resolve({ available: true });
        if (path === 'mcp.appToolCall') return call;
        if (path === 'blobs.read') return read;
        return original;
      });
    },
  });
  setDataLayerForTests(h.layer);
  close = () => {
    setDataLayerForTests(undefined);
    h.layer.dispose();
    h.core.dispose();
  };
  render(
    <DataLayerProvider layer={h.layer}>
      <McpAppBlock block={block} />
    </DataLayerProvider>,
  );
  return { read, call };
}

it('L30 AC 33: a page of an agent has the policy of artifacts first and an opaque sandbox', async () => {
  const read = vi.fn(() => Promise.resolve(answer()));
  render(<SrcdocFrame title="Page" blobId={block.frameBlobId} read={read} fallback={null} phone />);
  const frame = await screen.findByTitle<HTMLIFrameElement>('Page');
  expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
  expect(policyOf(documentOf(frame).html)).toBe(ARTIFACT_CSP);
});

it('L30 AC 33: an MCP App has a policy without a network and says so, and only its own frame with a gesture calls a tool', async () => {
  const { call } = phone(true);
  const frame = await screen.findByTitle<HTMLIFrameElement>(block.resourceUri);
  expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
  const { own, heard, html } = documentOf(frame);
  expect(policyOf(html)).toBe(frameCsp([]));
  expect(screen.getByText(/network access works on your computer only/)).toBeVisible();

  const post = (data: unknown, source: Window = own) =>
    fireEvent(window, new MessageEvent('message', { source, origin: 'null', data }));
  const kodaGesture = 'f'.repeat(32);
  post({ kodaGesture });
  const { frameToken } = heard.mock.calls[0]?.[0] as { frameToken: string };
  const rpc = (id: number, method: string, params: object) => ({
    ...{ jsonrpc: '2.0', frameToken, id, method, params },
  });
  const appInfo = { name: 'Widget', version: '1' };
  post(rpc(1, 'ui/initialize', { protocolVersion: '2026-01-26', appInfo, appCapabilities: {} }));
  const tool = rpc(2, 'tools/call', { name: 'refresh', arguments: {} });

  post(tool);
  post({ kodaGesture, at: Date.now() - 5_001 });
  post(tool);
  // A right one from another window, with a gesture that is fresh.
  post({ kodaGesture, at: Date.now() });
  post(tool, window);
  expect(call).not.toHaveBeenCalled();
  post(tool);
  await vi.waitFor(() => expect(call).toHaveBeenCalledOnce());
  // One gesture is one call.
  post(tool);
  expect(call).toHaveBeenCalledOnce();
});

it('L30 AC 33: with MCP Apps off the block says so and reads nothing', async () => {
  const { read } = phone(false);
  expect(await screen.findByText(/interactive app/i)).toBeVisible();
  expect(screen.queryByTitle(block.resourceUri)).toBeNull();
  expect(read).not.toHaveBeenCalled();
});
