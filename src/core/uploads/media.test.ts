import { setImmediate as yieldTurn } from 'node:timers/promises';
import { pcm, pdf, webm } from './media-fixtures';
import { afterEach, describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { FakeClock, realClock } from '../kernel';
import { createMediaWorker } from './media';

const media = createMediaWorker({ clock: realClock });
afterEach(() => media.close());

describe('L14 media worker', () => {
  it('L14 AC 3 detects a disguised PNG by its bytes and returns its actual dimensions', async () => {
    const bytes = await sharp({
      create: { width: 10, height: 15, channels: 3, background: 'blue' },
    })
      .png()
      .toBuffer();
    expect(await media.inspect(bytes, 'fake.pdf')).toMatchObject({
      mime: 'image/png',
      width: 10,
      height: 15,
      flags: { extension_mismatch: true },
    });
  });
  it('recognises executable scripts independently of their labels and refuses binary-as-text', async () => {
    expect(await media.inspect(Buffer.from('#!/bin/sh\nexit\n'), 'a.txt')).toMatchObject({
      flags: { executable: true },
    });
    expect(await media.inspect(Uint8Array.of(0xff, 0x90, 0, 1), 'data.md')).toMatchObject({
      mime: 'application/octet-stream',
      flags: { extension_mismatch: true },
    });
  });
  it('L14 AC 4 rejects images over the decode cap and survives corrupt inputs', async () => {
    const bytes = await sharp({
      create: { width: 10000, height: 6000, channels: 3, background: 'white' },
    })
      .jpeg()
      .toBuffer();
    await expect(media.inspect(bytes, 'huge.jpg')).rejects.toMatchObject({
      code: 'upload.image_too_large',
    });
    await expect(media.inspect(bytes.subarray(0, 150), 'broken.jpeg')).rejects.toMatchObject({
      code: 'upload.image_too_large',
    });
    expect(await media.inspect(Buffer.from('plain'), 'a.md')).toMatchObject({
      mime: 'text/markdown',
    });
  });
  it('L14 AC 6 strips EXIF, applies orientation and preserves transparency only when needed', async () => {
    const photo = await sharp({
      create: { width: 3000, height: 900, channels: 3, background: 'blue' },
    })
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer();
    const result = await media.image(photo, 'model-image');
    const info = await sharp(result.data).metadata();
    expect(info).toMatchObject({ format: 'jpeg', width: 614, height: 2048 });
    expect(info.exif).toBeUndefined();
    const alpha = await sharp({
      create: { width: 80, height: 30, channels: 4, background: 'transparent' },
    })
      .png()
      .toBuffer();
    expect(await media.image(alpha, 'model-image')).toMatchObject({ mime: 'image/png' });
  });
  it('L14 AC 4 bounds SVG rasterization before rendering labels', async () => {
    const bytes = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="10000" height="6000"><text x="1" y="12">A</text></svg>',
    );
    await expect(media.inspect(bytes, 'wide.svg')).rejects.toMatchObject({
      code: 'upload.image_too_large',
    });
    await expect(media.image(bytes, 'display-image')).rejects.toMatchObject({
      code: 'upload.not_found',
    });
  });
  it('L14 §5.4, R5674: gives up on a file after thirty seconds, not ten', async () => {
    const clock = new FakeClock();
    const hanging = new URL('data:text/javascript,setInterval(()=>{},1000)');
    const slow = createMediaWorker({ clock, workerPath: hanging });
    let end: unknown;
    const result = slow.inspect(Buffer.from('a'), 'a.txt').catch((error: unknown) => (end = error));
    await yieldTurn();
    clock.advance(29_999);
    await yieldTurn();
    expect(end).toBeUndefined();
    clock.advance(1);
    expect(await result).toMatchObject({ code: 'upload.not_found' });
  });
  it('stops a cancelled request without sharing output with the next worker', async () => {
    await expect(media.inspect(Buffer.from('a'), 'a.txt', AbortSignal.abort())).rejects.toThrow();
    expect(await media.inspect(Buffer.from('b'), 'b.txt')).toMatchObject({ mime: 'text/plain' });
  });
});

it('measures actual WAV duration and per-window PCM amplitude', async () => {
  const bytes = pcm(3);
  expect(await media.inspect(bytes, 'a.wav')).toMatchObject({ durationMs: 3000 });
  const wave = await media.wave(bytes);
  expect(wave.waveform).toEqual([0.5, ...Array<number>(62).fill(0), 0.25]);
  expect(wave.durationMs).toBe(3000);
  await expect(media.wave(bytes.subarray(0, 32))).rejects.toMatchObject({
    code: 'voice.unavailable',
  });
});
it('extracts selected pages from a real PDF and converts passive HTML to Markdown', async () => {
  const bytes = pdf(4);
  expect(await media.inspect(bytes, 'a.pdf')).toMatchObject({ pageCount: 4 });
  expect(await media.pdf(bytes, [3])).toBe('Example page 3');
  expect(
    await media.markdown(Buffer.from('<h1>Heading</h1><script>forbidden()</script>'), 'html'),
  ).toBe('# Heading');
});

it('distinguishes a WebM microphone recording from a video with an audio track', async () => {
  expect(await media.inspect(webm(), 'voice.webm')).toMatchObject({
    mime: 'audio/webm',
    durationMs: 1000,
  });
  expect(await media.inspect(webm(true), 'clip.webm')).toMatchObject({ mime: 'video/webm' });
});

it('retains the article and excludes menus and scripts from HTML attachments', async () => {
  const page =
    '<html><body><nav>Menu</nav><main><article><p>Example prose that should appear in the prompt.</p></article></main><script>action()</script></body></html>';
  const result = await media.markdown(Buffer.from(page), 'html');
  expect(result).toContain('Example prose');
  expect(result).not.toContain('Menu');
  expect(result).not.toContain('action()');
});
