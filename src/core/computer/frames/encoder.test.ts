import { afterEach, describe, expect, it } from 'vitest';
import { imageSource } from '../../kernel/image-codec';
import { FakeClock, realClock } from '../../kernel';
import { createFrameEncoder, MAX_WAITING, type FrameEncoder } from './encoder';
import { DEFAULT_LIMITS } from './scale';
import { screen } from './testing';

const encoders: FrameEncoder[] = [];
const encoder = (options: Partial<Parameters<typeof createFrameEncoder>[0]> = {}) => {
  const made = createFrameEncoder({ clock: realClock, ...options });
  encoders.push(made);
  return made;
};
afterEach(async () => {
  await Promise.all(encoders.splice(0).map((e) => e.close()));
});
const timedOut = expect.objectContaining({ code: 'computer.capture_timeout' });

async function colour(bytes: Uint8Array) {
  const { data } = await (await imageSource(bytes)).raster().raw().toBuffer({
    resolveWithObject: true,
  });
  return [...data.subarray(0, 3)];
}

describe('the encoder', () => {
  it('L23 §5.3: scales a raw screen, stores WebP and gives the model PNG', async () => {
    const out = await encoder().frame(screen(2880, 1800), DEFAULT_LIMITS, 'png');
    const stored = (await imageSource(out.stored)).meta;
    const model = (await imageSource(out.forModel)).meta;
    expect(stored).toMatchObject({ format: 'webp', width: 1356, height: 848 });
    expect(model).toMatchObject({ format: 'png', width: 1356, height: 848, hasAlpha: false });
    expect(out).toMatchObject({ widthPx: 1356, heightPx: 848 });
    // Blue and red are not exchanged, and the alpha of a screen is not transparency.
    expect(await colour(out.forModel)).toEqual([10, 120, 240]);
  });

  it('takes the PNG of a page, and jpeg or webp for a model', async () => {
    const e = encoder();
    const page = await e.frame(screen(64, 32), DEFAULT_LIMITS, 'png');
    const jpeg = await e.frame({ format: 'encoded', data: page.forModel }, DEFAULT_LIMITS, 'jpeg');
    expect((await imageSource(jpeg.forModel)).meta).toMatchObject({ format: 'jpeg', width: 64 });
    const webp = await e.frame({ format: 'encoded', data: page.forModel }, DEFAULT_LIMITS, 'webp');
    expect(Buffer.from(webp.forModel).equals(webp.stored)).toBe(true);
  });

  it('makes a preview of at most 640 pixels', async () => {
    const e = encoder();
    const { stored } = await e.frame(screen(1300, 650), DEFAULT_LIMITS, 'webp');
    const preview = await e.preview(stored);
    expect(preview).toMatchObject({ widthPx: 640, heightPx: 320 });
    expect((await imageSource(preview.jpeg)).meta.format).toBe('jpeg');
  });

  it('refuses a picture that lies about its size or is no picture, and goes on', async () => {
    const e = encoder();
    const bad = { ...screen(10, 10), widthPx: 20 };
    await expect(e.frame(bad, DEFAULT_LIMITS, 'png')).rejects.toEqual(timedOut);
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>');
    await expect(e.frame({ format: 'encoded', data: svg }, DEFAULT_LIMITS, 'png')).rejects.toEqual(
      timedOut,
    );
    await expect(e.frame(screen(8, 8), DEFAULT_LIMITS, 'png')).resolves.toMatchObject({
      widthPx: 8,
    });
  });

  it('holds only a few pictures at a time', async () => {
    const e = encoder();
    const all = Array.from({ length: MAX_WAITING + 1 }, () =>
      e.frame(screen(32, 32), DEFAULT_LIMITS, 'png').then(
        () => 'ok',
        (error: { code: string }) => error.code,
      ),
    );
    const results = await Promise.all(all);
    expect(results.filter((r) => r === 'ok')).toHaveLength(MAX_WAITING);
    expect(results.at(-1)).toBe('computer.capture_timeout');
  });

  it('gives up on a worker that hangs and starts another', async () => {
    const clock = new FakeClock();
    const hanging = new URL('data:text/javascript,setInterval(()=>{},1000)');
    const e = encoder({ clock, workerPath: hanging });
    const result = e.frame(screen(8, 8), DEFAULT_LIMITS, 'png').catch((error: unknown) => error);
    await new Promise((resolve) => setImmediate(resolve));
    clock.advance(10_000);
    expect(await result).toEqual(timedOut);
  });

  it('answers after a close', async () => {
    const e = encoder();
    await e.close();
    await expect(e.frame(screen(8, 8), DEFAULT_LIMITS, 'png')).rejects.toEqual(timedOut);
  });
});
