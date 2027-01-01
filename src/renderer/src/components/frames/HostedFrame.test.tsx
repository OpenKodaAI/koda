import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import html from '../../../pwa/frame.html?raw';
import { FRAME_PAGE, HostedFrame } from './HostedFrame';

it('L24 §5.12: gives its document to its own frame only, when that frame says it is ready', () => {
  const receive = vi.fn();
  const bridge = { enabled: true, token: 'widget', connectDomains: [], receive };
  render(<HostedFrame title="Page" document="<p>one</p>" bridge={bridge} />);
  const frame = screen.getByTitle<HTMLIFrameElement>('Page');
  expect(frame.getAttribute('src')).toBe(FRAME_PAGE);
  expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
  expect(frame.getAttribute('allow')).toBe('');
  expect(frame.hasAttribute('srcdoc')).toBe(false);
  const own = frame.contentWindow as Window;
  const heard = vi.spyOn(own, 'postMessage').mockImplementation(() => {});
  const post = (data: unknown, source: Window = own, origin = 'null') =>
    fireEvent(window, new MessageEvent('message', { source, origin, data }));
  post({ kodaFrame: 'ready' }, window);
  post({ kodaFrame: 'ready' }, own, 'https://other.test');
  post({ kodaFrame: 'other' });
  post('ready');
  post(null);
  expect(heard).not.toHaveBeenCalled();
  post({ kodaFrame: 'ready' });
  expect(heard.mock.calls).toEqual([
    [{ kodaFrame: 'document', title: 'Page', html: '<p>one</p>' }, '*'],
  ]);
  // What the document says to its app takes the same way.
  post({ jsonrpc: '2.0', frameToken: 'widget', method: 'ui/initialize', id: 1, params: {} });
  expect(receive).toHaveBeenCalledOnce();
});

/** The script of the static page, with a window that is nobody's. */
function page() {
  const code = /<script>([^]*)<\/script>/.exec(html)?.[1] ?? '';
  const app = { postMessage: vi.fn() };
  let listener: (event: unknown) => void = () => undefined;
  const made: Record<string, unknown>[] = [];
  const document = {
    createElement: () => {
      const one = { setAttribute: vi.fn(), contentWindow: { postMessage: vi.fn() } };
      made.push(one);
      return one;
    },
    body: { append: vi.fn() },
  };
  const names = ['parent', 'window', 'document', 'addEventListener'];
  // The static page of this repository, which no bundler sees.
  new Function(...names, code)(app, {}, document, (_: string, heard: typeof listener) => {
    listener = heard;
  });
  return { app, made, hear: (source: unknown, data: unknown) => listener({ source, data }) };
}

it('L24 §5.12: the static page takes one document of its parent and then only hands messages on', () => {
  const { app, made, hear } = page();
  expect(app.postMessage.mock.calls).toEqual([[{ kodaFrame: 'ready' }, '*']]);
  const first = { kodaFrame: 'document', title: 'One', html: '<p>one</p>' };
  hear({}, first);
  hear(app, { ...first, html: 1 });
  hear(app, { method: 'x' });
  expect(made).toHaveLength(0);
  hear(app, first);
  hear(app, { ...first, html: '<p>two</p>' });
  expect(made).toHaveLength(1);
  expect(made[0]).toMatchObject({ srcdoc: '<p>one</p>', title: 'One' });
  const inside = made[0]?.contentWindow as { postMessage: ReturnType<typeof vi.fn> };
  hear(inside, { kodaFrame: 'ready' });
  hear({}, { id: 1 });
  expect(app.postMessage).toHaveBeenCalledOnce();
  hear(inside, { id: 2 });
  hear(app, { id: 3 });
  expect(app.postMessage).toHaveBeenLastCalledWith({ id: 2 }, '*');
  expect(inside.postMessage.mock.calls).toEqual([[{ id: 3 }, '*']]);
});
