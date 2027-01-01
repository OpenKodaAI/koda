import Module, { createRequire } from 'node:module';
import type Sharp from 'sharp';

const fromWorker = createRequire(import.meta.url);
const wasm = process.platform === 'linux' && Boolean(process.versions['electron']);
const MAX_PIXELS = 50_000_000;
let codec: typeof Sharp | undefined;

function loadSharp(): typeof Sharp {
  if (!wasm) return fromWorker('sharp') as typeof Sharp;

  // Electron and libvips can resolve GObject calls against different GLib copies (ADR 0053).
  const binding = fromWorker.resolve('@img/sharp-wasm32/sharp.node');
  const hook = Module.registerHooks({
    resolve(specifier, context, next) {
      const native = specifier.endsWith('.node') && specifier.includes('sharp-linux');
      return next(native ? binding : specifier, context);
    },
  });
  try {
    return fromWorker('sharp') as typeof Sharp;
  } finally {
    hook.deregister();
  }
}

function imageCodec(): typeof Sharp {
  if (!codec) {
    const sharp = loadSharp();
    sharp.cache(false);
    sharp.concurrency(1);
    codec = sharp;
  }
  return codec;
}

async function rasterizeSvg(bytes: Uint8Array, width: number, height: number) {
  // The Wasm loader drops labels. Outlining text alone also loses embedded rasters.
  const { Image, createCanvas } = await import('@napi-rs/canvas');
  const image = new Image(width, height);
  image.src = bytes;
  await image.decode();
  const canvas = createCanvas(width, height);
  canvas.getContext('2d').drawImage(image, 0, 0, width, height);
  return canvas.toBuffer('image/png');
}

export async function imageSource(bytes: Uint8Array) {
  const sharp = imageCodec();
  const open = (input: Uint8Array) =>
    sharp(input, { limitInputPixels: MAX_PIXELS, failOn: 'error', sequentialRead: true });
  const meta = await open(bytes).metadata();
  const { width, height } = meta.autoOrient;
  if (width * height * (meta.pages ?? 1) > MAX_PIXELS) throw new Error();
  const svg = wasm && meta.format === 'svg';
  const input = svg ? await rasterizeSvg(bytes, width, height) : bytes;
  return { meta, raster: () => open(input) };
}

/** Pixels of a screen, top row first, three bytes each. */
export function rawSource(rgb: Uint8Array, width: number, height: number) {
  if (width * height > MAX_PIXELS) throw new Error();
  return imageCodec()(rgb, {
    limitInputPixels: MAX_PIXELS,
    raw: { width, height, channels: 3 },
  });
}
