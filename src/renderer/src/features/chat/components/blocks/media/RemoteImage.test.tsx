import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/design-system/primitives';
import { DataLayerProvider } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness, wrapClient, type Harness } from '@/services/data/test-harness';
import { initI18n } from '@/shared/i18n';
import { Markdown } from '../text/Markdown';
import { ImageTaintContext, RemoteImage } from './RemoteImage';
import { base64url, proxyUrl, remoteOf } from './remote-images';

initI18n({}, 'en');

const remote = { url: 'https://img.example.com/a.png?x=1', host: 'img.example.com' };
let harness: Harness;
let denied: string | null;

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  denied = null;
  harness = createHarness({
    target: 'web',
    params: 'live=off',
    client: ({ client }) =>
      wrapClient(client, (path, call) =>
        path === 'media.blockedRedirect'
          ? async (...args) => {
              await call(...args);
              return { host: denied };
            }
          : call,
      ),
  });
  setDataLayerForTests(harness.layer);
});
afterEach(() => {
  setDataLayerForTests(undefined);
  vi.useRealTimers();
});

const settle = () => act(() => vi.advanceTimersByTimeAsync(500));

const show = (node: React.ReactNode) =>
  render(
    <TooltipProvider>
      <DataLayerProvider layer={harness.layer}>{node}</DataLayerProvider>
    </TooltipProvider>,
  );

describe('koda-img addresses (L03 §3, §5.8)', () => {
  it('encodes the URL as base64url without padding, and adds the token', () => {
    expect(base64url('https://a.example/x?y=1&z=é')).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(proxyUrl('https://a.example/')).toBe(
      `koda-img://proxy/${base64url('https://a.example/')}`,
    );
    expect(proxyUrl('https://a.example/', 'tok')).toBe(
      `koda-img://proxy/${base64url('https://a.example/')}?t=tok`,
    );
    expect(atob(base64url('https://a.example/').replace(/-/g, '+').replace(/_/g, '/'))).toContain(
      'a.example',
    );
  });

  it('knows an http(s) URL from anything it must never load', () => {
    expect(remoteOf('https://Img.Example.com/a.png')).toEqual({
      url: 'https://Img.Example.com/a.png',
      host: 'img.example.com',
    });
    expect(remoteOf('file:///etc/passwd')).toBeNull();
    expect(remoteOf('javascript:alert(1)')).toBeNull();
    expect(remoteOf('https://user:pw@example.com/')).toBeNull();
    expect(remoteOf(undefined)).toBeNull();
  });
});

describe('RemoteImage (L03 §5.10)', () => {
  it('shows the placeholder and fetches nothing until the person clicks', () => {
    const { container } = show(<RemoteImage remote={remote} alt="Chart" />);
    expect(screen.getByText('Load image from img.example.com')).toBeInTheDocument();
    expect(container.querySelector('img')).toBeNull();
    expect(harness.callsTo('media.allowOnce')).toHaveLength(0);
  });

  it('Load once asks for a token for that URL, then loads through koda-img with it', async () => {
    const { container } = show(<RemoteImage remote={remote} alt="Chart" />);
    fireEvent.click(screen.getByRole('button', { name: 'Load once' }));
    await settle();
    expect(harness.callsTo('media.allowOnce').at(-1)?.input).toMatchObject({ url: remote.url });
    const image = container.querySelector('img');
    expect(image?.getAttribute('src')).toMatch(
      new RegExp(`^koda-img://proxy/${base64url(remote.url)}\\?t=mock-allow-once-`),
    );
  });

  it('Always load first says it is host-wide, and adds the host only after confirming', async () => {
    const { container } = show(<RemoteImage remote={remote} alt="Chart" />);
    fireEvent.click(screen.getByRole('button', { name: 'Always load from img.example.com' }));
    expect(await screen.findByText(/every image on img\.example\.com/)).toBeInTheDocument();
    expect(harness.callsTo('media.addHost')).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Always load' }));
    await settle();
    expect(harness.callsTo('media.addHost').at(-1)?.input).toMatchObject({
      host: 'img.example.com',
    });
    expect(container.querySelector('img')?.getAttribute('src')).toBe(
      `koda-img://proxy/${base64url(remote.url)}`,
    );
  });

  it('cancelling the confirmation adds nothing', async () => {
    show(<RemoteImage remote={remote} alt="Chart" />);
    fireEvent.click(screen.getByRole('button', { name: 'Always load from img.example.com' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    await settle();
    expect(harness.callsTo('media.addHost')).toHaveLength(0);
  });

  it('an allowed host loads other images without a click only in a run known clean', async () => {
    const other = { url: 'https://img.example.com/b.png', host: 'img.example.com' };
    const first = show(<RemoteImage remote={remote} alt="Chart" />);
    fireEvent.click(screen.getByRole('button', { name: 'Always load from img.example.com' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Always load' }));
    await settle();
    first.unmount();
    const unknown = show(<RemoteImage remote={other} alt="B" />);
    expect(unknown.container.querySelector('img')).toBeNull();
    unknown.unmount();
    const clean = show(
      <ImageTaintContext value="clean">
        <RemoteImage remote={other} alt="B" />
      </ImageTaintContext>,
    );
    expect(clean.container.querySelector('img')?.getAttribute('src')).toBe(
      `koda-img://proxy/${base64url(other.url)}`,
    );
  });

  it('N6: sees a grant issued in another window and removes a displayed image on revocation', async () => {
    await harness.client.media.addHost({ host: remote.host });
    const { container } = show(
      <ImageTaintContext value="clean">
        <RemoteImage remote={remote} alt="Chart" />
      </ImageTaintContext>,
    );
    await settle();
    expect(container.querySelector('img')?.getAttribute('src')).toBe(proxyUrl(remote.url));
    await act(async () => {
      await harness.client.media.removeHost({ host: remote.host });
    });
    await settle();
    expect(container.querySelector('img')).toBeNull();
  });

  it('N6: a default grant covers only its exact secure avatar path in a clean session', async () => {
    const host = 'avatars.githubusercontent.com';
    const urls = [
      'https://avatars.githubusercontent.com/u/7',
      'https://avatars.githubusercontent.com/uploads/7',
      'http://avatars.githubusercontent.com/u/7',
    ];
    const { container } = show(
      <ImageTaintContext value="clean">
        {urls.map((url) => (
          <RemoteImage key={url} remote={{ url, host }} />
        ))}
      </ImageTaintContext>,
    );
    await settle();
    expect(Array.from(container.querySelectorAll('img'), (img) => img.getAttribute('src'))).toEqual(
      [proxyUrl('https://avatars.githubusercontent.com/u/7')],
    );
  });

  it('N6: a one-off click never transfers to another message with the same URL', async () => {
    const first = show(<RemoteImage remote={remote} />);
    fireEvent.click(screen.getByRole('button', { name: /Load once/i }));
    await settle();
    expect(first.container.querySelector('img')).not.toBeNull();
    first.unmount();
    const next = show(
      <ImageTaintContext value="tainted">
        <RemoteImage remote={remote} />
      </ImageTaintContext>,
    );
    await settle();
    expect(next.container.querySelector('img')).toBeNull();
  });

  it('derives the proposed grant from the URL, even if the block supplies another hostname', () => {
    show(<RemoteImage remote={{ ...remote, host: 'decoy.example' }} />);
    expect(screen.getByText('Load image from img.example.com')).toBeInTheDocument();
    expect(screen.queryByText(/decoy/)).toBeNull();
  });

  it('L03 §5.10: shows the denied hop and confirms that host, then retries the original URL', async () => {
    await harness.client.media.addHost({ host: remote.host });
    show(
      <ImageTaintContext value="clean">
        <RemoteImage remote={remote} alt="Chart" />
      </ImageTaintContext>,
    );
    await settle();
    for (const host of ['cdn.example', 'edge.example']) {
      denied = host;
      fireEvent.error(screen.getByRole('img', { name: 'Chart' }));
      await settle();
      expect(harness.callsTo('media.blockedRedirect').at(-1)?.input).toEqual({ url: remote.url });
      expect(screen.getByText('Load image from ' + host)).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Always load from ' + host }));
      expect(screen.getByRole('dialog')).toHaveTextContent('every image on ' + host);
      expect(screen.getByRole('dialog')).toHaveTextContent('IP address');
      expect(harness.callsTo('media.addHost').at(-1)?.input).not.toMatchObject({ host });
      fireEvent.click(screen.getByRole('button', { name: 'Always load' }));
      await settle();
      expect(harness.callsTo('media.addHost').at(-1)?.input).toMatchObject({ host });
      expect(screen.getByRole('img', { name: 'Chart' }).getAttribute('src')).toBe(
        proxyUrl(remote.url),
      );
    }
    expect(harness.callsTo('media.allowOnce')).toHaveLength(0);
    denied = 'one-off.example';
    fireEvent.error(screen.getByRole('img', { name: 'Chart' }));
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Load once' }));
    await settle();
    expect(harness.callsTo('media.allowOnce').at(-1)?.input).toMatchObject({ url: remote.url });
    expect(harness.callsTo('media.addHost')).toHaveLength(3);
  });

  it('shows the placeholder again, naming the host, when the proxy refuses the image', async () => {
    const { container } = show(<RemoteImage remote={remote} alt="Chart" />);
    fireEvent.click(screen.getByRole('button', { name: 'Load once' }));
    await settle();
    const image = container.querySelector('img');
    expect(image).not.toBeNull();
    fireEvent.error(image as Element);
    await waitFor(() =>
      expect(
        screen.getByText('Could not load the image from img.example.com.'),
      ).toBeInTheDocument(),
    );
    expect(container.querySelector('img')).toBeNull();
  });
});

describe('markdown images (adv-m3 #23)', () => {
  it('a remote image is the click-to-load placeholder, never an <img>', () => {
    const { container } = show(<Markdown>{'![a chart](https://img.example.com/a.png)'}</Markdown>);
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByText('Load image from img.example.com')).toBeInTheDocument();
  });

  it('an image with any other source loads nothing', () => {
    const { container } = show(<Markdown>{'![local](file:///etc/passwd)'}</Markdown>);
    expect(container.querySelector('img')).toBeNull();
    expect(screen.queryByText(/Load image/)).toBeNull();
  });
});
