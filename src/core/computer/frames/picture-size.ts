/** The size of a picture for a model (L23 §5.3). The worker loads this file, so it imports nothing. */

export interface PictureSize {
  widthPx: number;
  heightPx: number;
  /** Pixels of the picture for each pixel of the source. Never above 1. */
  scale: number;
}

export function pictureSize(
  widthPx: number,
  heightPx: number,
  limits: { maxWidth: number; maxHeight: number; maxPixels: number },
): PictureSize {
  const scale = Math.min(
    1,
    limits.maxWidth / widthPx,
    limits.maxHeight / heightPx,
    Math.sqrt(limits.maxPixels / (widthPx * heightPx)),
  );
  return {
    widthPx: Math.max(1, Math.round(widthPx * scale)),
    heightPx: Math.max(1, Math.round(heightPx * scale)),
    scale,
  };
}
