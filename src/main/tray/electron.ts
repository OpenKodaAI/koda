import { Menu, nativeImage, Tray, type NativeImage } from 'electron';
import { trayPicture, type TrayLook } from './picture';
import type { TraySurface } from './tray';

const isMac = process.platform === 'darwin';
/** A side of the picture in points, and the scales a display can have here. */
const POINTS = process.platform === 'linux' ? 22 : 16;
const SCALES = process.platform === 'win32' ? [1, 1.25, 1.5, 2, 3] : [1, 2];

function image(look: TrayLook): NativeImage {
  // Red says more than the colour of the menu bar.
  const template = isMac && look !== 'controlling';
  const drawn = nativeImage.createEmpty();
  for (const scaleFactor of SCALES) {
    const size = POINTS * scaleFactor;
    const buffer = trayPicture(look, size, template);
    drawn.addRepresentation({ scaleFactor, width: size, height: size, buffer });
  }
  drawn.setTemplateImage(template);
  return drawn;
}

/** The tray over Electron. `open` is a click on the picture itself; on a Mac that opens the menu. */
export function traySurface(open: () => void): TraySurface {
  const pictures = new Map<TrayLook, NativeImage>();
  const pictureOf = (look: TrayLook) => {
    const picture = pictures.get(look) ?? image(look);
    pictures.set(look, picture);
    return picture;
  };
  // Kept by reference: a collected tray disappears.
  const tray = new Tray(pictureOf('normal'));
  let shown: TrayLook = 'normal';
  if (!isMac) tray.on('click', () => open());
  return {
    draw({ look, tooltip, items }) {
      if (look !== shown) tray.setImage(pictureOf(look));
      shown = look;
      tray.setToolTip(tooltip);
      tray.setContextMenu(
        Menu.buildFromTemplate(
          items.map((item) =>
            'separator' in item
              ? { type: 'separator' as const }
              : { label: item.label, enabled: item.run !== undefined, click: () => item.run?.() },
          ),
        ),
      );
    },
  };
}
