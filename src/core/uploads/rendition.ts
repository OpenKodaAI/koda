import { imageSource } from '../kernel/image-codec.ts';
import { MB, MODEL_IMAGE_BYTES, type Raster, type Rendition } from './media-schema.ts';

const edge = { 'model-image': 2048, 'display-image': 4096, thumbnail: 320, avatar: 512 };

export async function dimensions(bytes: Uint8Array) {
  const { meta, raster } = await imageSource(bytes);
  const { width, height } = meta.autoOrient;
  // Header parsing alone accepts truncated images.
  await raster().resize(1, 1).toBuffer();
  return { width, height };
}

export async function render(bytes: Uint8Array, kind: Rendition): Promise<Raster> {
  const { meta, raster } = await imageSource(bytes);
  const square = kind === 'avatar';
  const png = square || (meta.hasAlpha && !(await raster().stats()).isOpaque);
  let side = edge[kind];
  const limit = square ? MB : kind === 'model-image' ? MODEL_IMAGE_BYTES : 100 * MB;
  while (side > 0) {
    const resized = raster()
      .autoOrient()
      .resize(side, side, {
        fit: square ? 'cover' : 'inside',
        withoutEnlargement: !square,
      });
    const output = png ? resized.png() : resized.jpeg({ quality: 85 });
    const { data, info } = await output.toBuffer({ resolveWithObject: true });
    if (data.length <= limit)
      return {
        data,
        mime: png ? 'image/png' : 'image/jpeg',
        width: info.width,
        height: info.height,
      };
    side = Math.floor(side * Math.min(0.9, Math.sqrt(limit / data.length)));
  }
  throw new Error();
}
