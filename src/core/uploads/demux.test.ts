import { expect, it } from 'vitest';
import {
  BufferSource,
  BufferTarget,
  EncodedAudioPacketSource,
  EncodedPacket,
  EncodedPacketSink,
  Input,
  Output,
  WEBM,
  WebMOutputFormat,
} from 'mediabunny';
import { testKernel } from '../kernel/testing';
import { realClock } from '../kernel';
import { demuxAudio } from './demux';

const signal = new AbortController().signal;

async function recording(timestamps: number[]) {
  const media = new Output({ format: new WebMOutputFormat(), target: new BufferTarget() });
  const source = new EncodedAudioPacketSource('opus');
  media.addAudioTrack(source);
  media.setMetadataTags({ title: 'source-title' });
  await media.start();
  for (const t of timestamps) {
    // A twenty-millisecond silence packet avoids a dependency on a system encoder.
    await source.add(new EncodedPacket(Uint8Array.of(0xf8, 0xff, 0xfe), 'key', t, 0.02), {
      decoderConfig: { codec: 'opus', numberOfChannels: 1, sampleRate: 48000 },
    });
  }
  await media.finalize();
  if (!media.target.buffer) throw new Error('fixture');
  return new Uint8Array(media.target.buffer);
}

function read(bytes: Uint8Array, abort = signal) {
  return demuxAudio(realClock, { bytes, signal: abort, mime: 'video/webm' });
}

it('L13 AC 3: emits bounded zero-based audio tracks on demand without source metadata', async () => {
  const bytes = await recording([0, 0.02, 599.98, 600, 600.02]);
  const spans = [];
  for await (const c of read(bytes)) {
    spans.push([c.startMs, c.endMs]);
    expect(c.mime).toBe('audio/webm');
    const input = new Input({ source: new BufferSource(c.audio), formats: [WEBM] });
    try {
      const track = await input.getPrimaryAudioTrack();
      if (!track) throw new Error('missing audio');
      expect(await input.getVideoTracks()).toHaveLength(0);
      expect((await input.getMetadataTags()).title).not.toBe('source-title');
      expect(await track.getCodec()).toBe('opus');
      expect((await new EncodedPacketSink(track).getFirstPacket())?.timestamp).toBe(0);
    } finally {
      input.dispose();
    }
  }
  expect(spans).toEqual([
    [0, 600000],
    [600000, 600040],
  ]);
});

it('validates all packet times before dispatching a first paid clip', async () => {
  const long = await recording([0, 600, 14400]);
  await expect(read(long).next()).rejects.toMatchObject({ code: 'knowledge.too_large' });
  await expect(read(Buffer.from('not a container')).next()).rejects.toMatchObject({
    code: 'knowledge.unsupported_type',
  });
  await expect(read(long, AbortSignal.abort()).next()).rejects.toMatchObject({
    code: 'rpc.cancelled',
  });
});

it('does not request the next segment after cancellation', async () => {
  const ctrl = new AbortController();
  const stream = read(await recording([0, 600]), ctrl.signal);
  expect((await stream.next()).done).toBe(false);
  ctrl.abort();
  await expect(stream.next()).rejects.toMatchObject({ code: 'rpc.cancelled' });
});

it('limits the lifetime of a nonresponsive demultiplexer with the injected clock', async () => {
  const { clock } = testKernel();
  const url = new URL(
    'data:text/javascript,' +
      encodeURIComponent(
        "import {parentPort} from 'node:worker_threads';parentPort.on('message',()=>{});",
      ),
  );
  const stream = demuxAudio(clock, { signal, bytes: Uint8Array.of(1), mime: 'audio/ogg' }, url);
  const pending = stream.next();
  clock.advance(60000);
  await expect(pending).rejects.toMatchObject({ code: 'knowledge.unsupported_type' });
  expect(clock.pendingTimers()).toBe(0);
});
