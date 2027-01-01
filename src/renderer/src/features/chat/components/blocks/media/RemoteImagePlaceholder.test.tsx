import { render, screen } from '@testing-library/react';
import { TooltipProvider } from '@/design-system/primitives';
import { initI18n } from '@/shared/i18n';
import type { MessageBlock } from '@/domain';
import { BlockRenderer } from '../BlockRenderer';

initI18n({}, 'en');

const remote = { url: 'https://img.example.com/a.png', host: 'img.example.com' };
const context = { conversationId: 'c1' };

const show = (block: MessageBlock) =>
  render(
    <TooltipProvider>
      <BlockRenderer block={block} context={context} />
    </TooltipProvider>,
  );

describe('click-to-load placeholder for a remote image the Core did not load (L03 §5.10)', () => {
  it('a gallery item that is only a remote image shows the host and fetches nothing', () => {
    const { container } = show({
      type: 'images',
      images: [{ id: 'i1', src: 'data:,', remote, alt: 'Chart', width: 100, height: 60 }],
    });
    expect(screen.getByText('Load image from img.example.com')).toBeInTheDocument();
    expect(container.querySelector('img')).toBeNull();
  });

  it('both actions are offered as buttons', () => {
    show({
      type: 'images',
      images: [{ id: 'i1', src: 'data:,', remote, alt: 'Chart', width: 100, height: 60 }],
    });
    expect(screen.getByRole('button', { name: 'Load once' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Always load from img.example.com' })).toBeEnabled();
  });

  it('a card with a remote cover and a link preview with a remote og:image show it too', () => {
    const { container } = show({
      type: 'cards',
      layout: 'grid',
      cards: [{ id: 'c1', title: 'Post', remoteImage: remote }],
    });
    expect(screen.getByText('Load image from img.example.com')).toBeInTheDocument();
    expect(container.querySelector('img')).toBeNull();
    show({
      type: 'link',
      url: 'https://example.com',
      site: 'example.com',
      title: 'A post',
      remoteImage: remote,
    });
    expect(screen.getAllByText('Load image from img.example.com')).toHaveLength(2);
  });

  it('a link row shows a thumbnail mark with the same name', () => {
    show({
      type: 'links',
      links: [
        { url: 'https://example.com/1', site: 'example.com', title: 'One', remoteImage: remote },
      ],
    });
    expect(
      screen.getByRole('img', { name: 'Load image from img.example.com' }),
    ).toBeInTheDocument();
  });
});
