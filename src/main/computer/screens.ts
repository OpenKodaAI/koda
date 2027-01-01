import { desktopCapturer, screen, type NativeImage } from 'electron';
import type { ScreenSource, Shot } from './capture';
import { describeDisplays, type DisplaySpace } from './displays';
import type { Box } from './own-windows';

function toPixels(box: Box): Box {
  if (process.platform === 'win32') return screen.dipToScreenRect(null, box);
  const from = screen.dipToScreenPoint({ x: Math.round(box.x), y: Math.round(box.y) });
  const to = screen.dipToScreenPoint({
    x: Math.round(box.x + box.width),
    y: Math.round(box.y + box.height),
  });
  return { ...from, width: to.x - from.x, height: to.y - from.y };
}

export const space: DisplaySpace = {
  platform: process.platform,
  ...(process.platform === 'darwin' ? {} : { toPixels }),
};

/** The screens, with their corner in the space of the driver (L23 §5.3). */
export const currentDisplays = () =>
  describeDisplays(screen.getAllDisplays(), screen.getPrimaryDisplay().id, space);

export const nativeDisplay = (displayId: string) =>
  screen.getAllDisplays().find(({ id }) => String(id) === displayId);

function shot(displayId: string, image: NativeImage): Shot {
  const { width, height } = image.getSize();
  return {
    displayId,
    size: { widthPx: width, heightPx: height },
    resize: ({ widthPx, heightPx }) =>
      shot(displayId, image.resize({ width: widthPx, height: heightPx, quality: 'best' })),
    pixels: () => image.toBitmap(),
  };
}

export const screens: ScreenSource = {
  displayIds: () => screen.getAllDisplays().map(({ id }) => String(id)),
  async shots({ widthPx, heightPx }) {
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: widthPx, height: heightPx },
    });
    return sources
      .filter(({ thumbnail }) => !thumbnail.isEmpty())
      .map(({ display_id, thumbnail }) => shot(display_id, thumbnail));
  },
};

/** A change of the free area (a dock, a panel) is no change of the screen. */
export function watchDisplays(changed: () => void): void {
  screen.on('display-added', changed);
  screen.on('display-removed', changed);
  screen.on('display-metrics-changed', (_event, _display, metrics) => {
    if (metrics.some((metric) => metric !== 'workArea')) changed();
  });
}
