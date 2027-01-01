import { useLayoutEffect } from 'react';
import { OpaqueFrame } from './OpaqueFrame';
import { render, screen, fireEvent } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ARTIFACT_CSP, FRAME_BOOTSTRAP, frameCsp } from '@koda/contracts/security/frame-csp';
import { SandboxFrame } from './SandboxFrame';
import { SrcdocFrame } from './SrcdocFrame';

const blobId = 'blb_' + 'b'.repeat(64);
const title = 'Demo';
const documentOf = (frame: HTMLElement) =>
  new DOMParser().parseFromString(frame.getAttribute('srcdoc') ?? '', 'text/html');
const ready = (text: string) =>
  vi.fn(async ({ offset, length }: { offset: number; length: number }) => {
    const data = new TextEncoder().encode(text);
    return {
      mime: 'text/html',
      totalBytes: data.length,
      bytes: btoa(
        Array.from(data.subarray(offset, offset + length), (byte) =>
          String.fromCharCode(byte),
        ).join(''),
      ),
    };
  });

it('L03 AC 35, L03 AC 15: the shared device policy precedes the first bootstrap, including across chunk boundaries', async () => {
  const first = '<script>' + FRAME_BOOTSTRAP + '</script>';
  const read = ready(first + '<p>' + 'Á'.repeat(135_000) + '</p>');
  render(<SrcdocFrame title={title} blobId={blobId} read={read} fallback={null} />);
  const frame = await screen.findByTitle(title);
  expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
  expect(frame.getAttribute('referrerpolicy')).toBe('no-referrer');
  expect(frame.getAttribute('allow')).toBe('');
  const parsed = documentOf(frame);
  const meta = parsed.head.firstElementChild;
  expect(meta?.tagName).toBe('META');
  expect(meta?.getAttribute('content')).toBe(ARTIFACT_CSP);
  expect(parsed.scripts[0]?.textContent).toBe(FRAME_BOOTSTRAP);
  expect(parsed.scripts).toHaveLength(1);
  expect(parsed.querySelector('p')?.textContent?.length).toBe(135_000);
  expect(read).toHaveBeenCalledTimes(2);
  expect(read.mock.calls[1]?.[0]).toMatchObject({ offset: 262_144 });
});

it('L03 AC 35 accepts initialization as soon as the frame commits and replaces the bridge atomically', () => {
  const receive = vi.fn();
  const next = vi.fn();
  function Host({ token, onMessage }: { token: string; onMessage: typeof receive }) {
    useLayoutEffect(() => {
      const frame = screen.getByTitle<HTMLIFrameElement>(title);
      const source = frame.contentWindow;
      const data = {
        jsonrpc: '2.0',
        method: 'ui/initialize',
        params: {},
        frameToken: token,
        id: 1,
      };
      window.dispatchEvent(new MessageEvent('message', { source, origin: 'null', data }));
    }, [token]);
    return (
      <OpaqueFrame
        title={title}
        document="<p>frame</p>"
        bridge={{ enabled: true, token, connectDomains: [], receive: onMessage }}
      />
    );
  }
  const { rerender } = render(<Host token="first" onMessage={receive} />);
  expect(receive).toHaveBeenCalledOnce();
  rerender(<Host token="second" onMessage={next} />);
  expect(receive).toHaveBeenCalledOnce();
  expect(next).toHaveBeenCalledOnce();
});

it('L03 AC 35: matches MCP headers exactly and validates the opaque sender before dispatch', async () => {
  const read = ready('<script>show()</script>');
  const receive = vi.fn();
  const mcp = {
    enabled: false,
    connectDomains: ['https://api.vendor.test'],
    token: 'widget',
    receive,
  };
  const props = { read, title, blobId, fallback: <span>Disabled</span> };
  const { rerender } = render(<SrcdocFrame {...props} mcp={mcp} />);
  expect(screen.getByText('Disabled')).toBeTruthy();
  expect(read).not.toHaveBeenCalled();
  rerender(<SrcdocFrame {...props} mcp={{ ...mcp, enabled: true }} />);
  const frame = (await screen.findByTitle(title)) as HTMLIFrameElement;
  const parsed = documentOf(frame);
  expect(parsed.head.firstElementChild?.getAttribute('content')).toBe(frameCsp(mcp.connectDomains));
  expect(parsed.scripts[0]?.textContent).toBe(FRAME_BOOTSTRAP);
  const data = { jsonrpc: '2.0', frameToken: 'widget', method: 'ui/initialize', id: 1, params: {} };
  const post = (value: unknown, source: Window | null, origin = 'null') =>
    fireEvent(window, new MessageEvent('message', { source, origin, data: value }));
  post(data, window);
  post(data, frame.contentWindow, 'https://other.test');
  post({ ...data, frameToken: 'foreign' }, frame.contentWindow);
  post({ ...data, params: { payload: 'x'.repeat(262_144) } }, frame.contentWindow);
  post({ ...data, method: 'tools/call' }, frame.contentWindow);
  post({ ...data, params: { attachment: new ArrayBuffer(300_000) } }, frame.contentWindow);
  post({ ...data, id: Number.NaN }, frame.contentWindow);
  expect(receive).not.toHaveBeenCalled();
  post(data, frame.contentWindow);
  expect(receive).toHaveBeenCalledOnce();
});

it('L14 AC 14: the desktop frame accepts only a registered scheme and uses an opaque sandbox', () => {
  const url = 'koda-artifact://' + 'a'.repeat(32) + '/index.html';
  const { rerender } = render(<SandboxFrame title={title} url={url} />);
  const frame = screen.getByTitle(title);
  expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
  expect(frame.getAttribute('referrerpolicy')).toBe('no-referrer');
  expect(frame.getAttribute('src')).toBe(url);
  for (const target of [
    'file:///index.html',
    'https://other.test',
    'javascript:alert(1)',
    'koda-artifact://bad/a',
  ]) {
    rerender(<SandboxFrame title={title} url={target} />);
    expect(screen.queryByTitle(title)).toBeNull();
  }
});

it('fails closed on a short read and never displays stale device bytes', async () => {
  const read = async () => ({ bytes: '', totalBytes: 42, mime: 'text/html' });
  render(
    <SrcdocFrame blobId={blobId} title={title} read={read} fallback={<span>Unavailable</span>} />,
  );
  expect(await screen.findByText('Unavailable')).toBeTruthy();
  expect(screen.queryByTitle(title)).toBeNull();
});
