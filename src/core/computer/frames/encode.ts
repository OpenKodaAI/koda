import { imageSource, rawSource } from '../../kernel/image-codec.ts';
import type { EncodedFrame, EncodedPreview, EncodeTask } from './messages.ts';
import { pictureSize } from './picture-size.ts';

/** Runs in the worker: scales and encodes one picture (L23 §5.3, R4445). */

const STORED = { quality: 80 } as const;
const PREVIEW_WIDTH = 640;

/** The screen gives BGRA. Its alpha means nothing, and a transparent picture would hide a pixel. */
function toRgb(bgra: Uint8Array, pixels: number): Uint8Array {
  if (bgra.byteLength !== pixels * 4) throw new Error();
  const rgb = new Uint8Array(pixels * 3);
  for (let from = 0, to = 0; from < bgra.length; from += 4, to += 3) {
    rgb[to] = bgra[from + 2] ?? 0;
    rgb[to + 1] = bgra[from + 1] ?? 0;
    rgb[to + 2] = bgra[from] ?? 0;
  }
  return rgb;
}

async function open(frame: Extract<EncodeTask, { task: 'frame' }>['frame']) {
  if (frame.format === 'bgra') {
    const { widthPx, heightPx } = frame;
    const rgb = toRgb(frame.data, widthPx * heightPx);
    return { widthPx, heightPx, raster: () => rawSource(rgb, widthPx, heightPx) };
  }
  const { meta, raster } = await imageSource(frame.data);
  // A screen or a page is never another kind of file.
  if (meta.format !== 'png' && meta.format !== 'jpeg') throw new Error();
  return { widthPx: meta.width, heightPx: meta.height, raster };
}

export async function encode(task: EncodeTask): Promise<EncodedFrame | EncodedPreview> {
  if (task.task === 'preview') {
    const { raster } = await imageSource(task.stored);
    const { data, info } = await raster()
      .resize({ width: PREVIEW_WIDTH, withoutEnlargement: true })
      .jpeg({ quality: 70 })
      .toBuffer({ resolveWithObject: true });
    return { jpeg: data, widthPx: info.width, heightPx: info.height };
  }
  const source = await open(task.frame);
  const size = pictureSize(source.widthPx, source.heightPx, task.limits);
  const { data, info } = await source
    .raster()
    .resize(size.widthPx, size.heightPx, { fit: 'fill', kernel: 'lanczos3' })
    .flatten({ background: '#ffffff' })
    .toColourspace('srgb')
    .raw()
    .toBuffer({ resolveWithObject: true });
  if (info.channels !== 3) throw new Error();
  const picture = () => rawSource(data, info.width, info.height);
  const stored = await picture().webp(STORED).toBuffer();
  const { modelFormat } = task;
  const forModel =
    modelFormat === 'webp'
      ? stored
      : await (
          modelFormat === 'png' ? picture().png() : picture().jpeg({ quality: 85 })
        ).toBuffer();
  return { stored, forModel, ...size };
}
