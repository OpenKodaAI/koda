import type { MakeLayer, Pen } from './paint';
import type { Size } from './stage';

export interface Playing {
  /** Seconds between two frames, at least. */
  interval: number;
  /** The moment of the drawing to start from, in seconds. */
  start: number;
  /** One frame only, and again when the size changes. */
  isStill: boolean;
  draw: (pen: Pen, size: Size, time: number, makeLayer: MakeLayer) => void;
}

/**
 * Draws frame by frame, and only while the canvas is on the screen and the window is in sight.
 * Returns what stops it.
 */
export function play(canvas: HTMLCanvasElement, playing: Playing): () => void {
  const pen = canvas.getContext('2d');
  if (!pen) return () => undefined;
  let layer: Pen | null = null;
  const makeLayer: MakeLayer = (width, height) => {
    layer ??= document.createElement('canvas').getContext('2d');
    if (layer && (layer.canvas.width !== width || layer.canvas.height !== height)) {
      layer.canvas.width = width;
      layer.canvas.height = height;
    }
    return layer;
  };

  let frame = 0;
  let first: number | undefined;
  let last = -Infinity;
  let time = playing.start;
  let isOnScreen = true;

  const paint = () => {
    // The size in the layout: a band that opens is still smaller on the screen.
    const size = { width: canvas.offsetWidth, height: canvas.offsetHeight };
    if (size.width === 0 || size.height === 0) return;
    const scale = window.devicePixelRatio || 1;
    const [width, height] = [Math.round(size.width * scale), Math.round(size.height * scale)];
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    pen.setTransform(scale, 0, 0, scale, 0, 0);
    playing.draw(pen, size, time, makeLayer);
  };
  const tick = (now: number) => {
    frame = requestAnimationFrame(tick);
    first ??= now;
    // Half a frame of a 60 Hz screen early is on time.
    if (now - last < playing.interval * 1000 - 8) return;
    last = now;
    time = playing.start + (now - first) / 1000;
    paint();
  };
  const sync = () => {
    const runs = !playing.isStill && isOnScreen && !document.hidden;
    if (runs && !frame) frame = requestAnimationFrame(tick);
    if (!runs && frame) {
      cancelAnimationFrame(frame);
      frame = 0;
    }
  };

  const sight =
    typeof IntersectionObserver === 'undefined'
      ? undefined
      : new IntersectionObserver((entries) => {
          isOnScreen = entries.at(-1)?.isIntersecting ?? true;
          sync();
        });
  sight?.observe(canvas);
  const room = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(paint);
  room?.observe(canvas);
  document.addEventListener('visibilitychange', sync);
  paint();
  sync();

  return () => {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    sight?.disconnect();
    room?.disconnect();
    document.removeEventListener('visibilitychange', sync);
  };
}
