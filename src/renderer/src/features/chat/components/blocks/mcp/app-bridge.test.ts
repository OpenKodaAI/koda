import { receiveMessage } from '@/components/frames/messages';
import { createAppBridge } from './app-bridge';

it('L15 AC 17: pins the bootstrap sender, ignores forged input and spends one trusted gesture', async () => {
  const send = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
  const invoke = vi.fn(async () => ({ content: [] }));
  const link = vi.fn();
  const bridge = createAppBridge([], invoke, link, vi.fn());
  const challenge = 'a'.repeat(32);
  const post = (data: unknown) => receiveMessage(bridge, data, window);
  post({ kodaGesture: challenge });
  expect(send).toHaveBeenCalledWith({ method: 'koda/frame', frameToken: bridge.token }, '*');
  const request = {
    jsonrpc: '2.0',
    method: 'tools/call',
    id: 1,
    params: { name: 'echo', arguments: {} },
    frameToken: bridge.token,
  };
  post({
    ...request,
    method: 'ui/initialize',
    params: {
      protocolVersion: '2026-01-26',
      appInfo: { name: 'widget', version: '1.0' },
      appCapabilities: {},
    },
  });
  post({ kodaGesture: 'b'.repeat(32), at: Date.now() });
  post({ ...request, gestureToken: 'forged' });
  expect(invoke).not.toHaveBeenCalled();
  post({ kodaGesture: challenge, at: Date.now() - 5001 });
  post(request);
  expect(invoke).not.toHaveBeenCalled();
  post({ kodaGesture: challenge, at: Date.now() });
  post({ ...request, frameToken: 'foreign' });
  post(request);
  post(request);
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(invoke).toHaveBeenCalledWith('echo', {}, expect.stringMatching(/^\d+:[0-9a-f]{32}$/));
  post({ ...request, method: 'ui/open-link', params: { url: 'file:///tmp' } });
  expect(link).not.toHaveBeenCalled();
  post({ ...request, method: 'ui/open-link', params: { url: 'https://widget.test' } });
  expect(link).toHaveBeenCalledWith('https://widget.test', expect.any(Function));
  await Promise.resolve();
  send.mockRestore();
});
