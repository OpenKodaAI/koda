import { parentPort } from 'node:worker_threads';
import {
  ADTS,
  FLAC,
  MATROSKA,
  MP3,
  MP4,
  MPEG_TS,
  OGG,
  QTFF,
  WAVE,
  WEBM,
  BufferSource,
  BufferTarget,
  EncodedAudioPacketSource,
  EncodedPacketSink,
  Input,
  Output,
  FlacOutputFormat,
  MkvOutputFormat,
  Mp3OutputFormat,
  Mp4OutputFormat,
  WavOutputFormat,
  WebMOutputFormat,
  type AudioCodec,
  type EncodedPacket,
  type InputAudioTrack,
  type OutputFormat,
} from 'mediabunny';
import { Clip, MAX_TRACK_MS, Recording, Reply } from './demux-schema.ts';
import { MAX_AUDIO_BYTES, MAX_AUDIO_MS, MB } from './media-schema.ts';

const formats = [WEBM, MATROSKA, MP4, QTFF, OGG, MP3, FLAC, WAVE, ADTS, MPEG_TS];
const payloadLimit = MAX_AUDIO_BYTES - MB;
const maxPackets = 60_000;
class TooLarge extends Error {}

function container(codec: AudioCodec): { mime: Clip['mime']; format: OutputFormat } {
  if (codec === 'opus' || codec === 'vorbis')
    return { format: new WebMOutputFormat(), mime: 'audio/webm' };
  if (codec === 'mp3') return { format: new Mp3OutputFormat(), mime: 'audio/mpeg' };
  if (codec === 'flac') return { format: new FlacOutputFormat(), mime: 'audio/flac' };
  if (codec.startsWith('pcm-')) return { format: new WavOutputFormat(), mime: 'audio/wav' };
  const mp4 = new Mp4OutputFormat();
  if (mp4.getSupportedAudioCodecs().includes(codec)) return { format: mp4, mime: 'audio/mp4' };
  return { format: new MkvOutputFormat(), mime: 'audio/x-matroska' };
}

const begin = (p: EncodedPacket) => Math.max(0, Math.round(p.timestamp * 1000));
const end = (p: EncodedPacket) => Math.round((p.timestamp + p.duration) * 1000);

async function validate(sink: EncodedPacketSink) {
  let last = -Infinity;
  for await (const p of sink.packets(undefined, undefined, { metadataOnly: true })) {
    if (!Number.isFinite(p.timestamp + p.duration) || p.timestamp < last || p.duration < 0)
      throw new Error('invalid timeline');
    if (end(p) > MAX_TRACK_MS || end(p) - begin(p) > MAX_AUDIO_MS || p.byteLength > payloadLimit)
      throw new TooLarge();
    last = p.timestamp;
  }
  if (last === -Infinity) throw new Error('empty track');
}

async function* batches(sink: EncodedPacketSink) {
  let start = 0;
  let group: EncodedPacket[] = [];
  let bytes = 0;
  for await (const packet of sink.packets()) {
    if (
      group.length &&
      (end(packet) - start > MAX_AUDIO_MS ||
        bytes + packet.byteLength > payloadLimit ||
        group.length >= maxPackets)
    ) {
      yield group;
      group = [];
      bytes = 0;
    }
    if (!group.length) start = begin(packet);
    group.push(packet);
    bytes += packet.byteLength;
  }
  if (group.length) yield group;
}

async function* segments(track: InputAudioTrack) {
  const codec = await track.getCodec();
  const decoderConfig = await track.getDecoderConfig();
  if (
    !codec ||
    !decoderConfig ||
    !container(codec).format.getSupportedAudioCodecs().includes(codec)
  )
    throw new Error('unsupported codec');
  const sink = new EncodedPacketSink(track);
  // Complete the timing pass before handing any segment to a paid service.
  await validate(sink);
  for await (const group of batches(sink)) {
    const first = group[0];
    const last = group.at(-1);
    if (!first || !last) throw new Error('empty group');
    const { format, mime } = container(codec);
    const output = new Output({ format, target: new BufferTarget() });
    const audio = new EncodedAudioPacketSource(codec);
    output.addAudioTrack(audio);
    await output.start();
    for (const packet of group) {
      const rebased = packet.clone({ timestamp: packet.timestamp - first.timestamp });
      await audio.add(rebased, { decoderConfig });
    }
    await output.finalize();
    const buffer = output.target.buffer;
    if (!buffer) throw new Error('missing output');
    if (buffer.byteLength > MAX_AUDIO_BYTES) throw new TooLarge();
    yield Clip.parse({
      audio: new Uint8Array(buffer),
      mime,
      startMs: begin(first),
      endMs: end(last),
    });
  }
}

async function* demux(value: unknown) {
  const { bytes } = Recording.parse(value);
  const input = new Input({ source: new BufferSource(bytes), formats });
  try {
    const track = await input.getPrimaryAudioTrack();
    if (!track) throw new Error('missing audio');
    yield* segments(track);
  } finally {
    input.dispose();
  }
}

const port = parentPort;
function send(message: Reply) {
  port?.postMessage(Reply.parse(message));
}
async function next(stream: AsyncGenerator<Clip>) {
  try {
    const result = await stream.next();
    if (result.done) return send({ done: true });
    send(result.value);
    port?.once('message', (command: unknown) => {
      if (command === 'next') void next(stream);
      else send({ error: 'knowledge.unsupported_type' });
    });
  } catch (error) {
    send({
      error: error instanceof TooLarge ? 'knowledge.too_large' : 'knowledge.unsupported_type',
    });
  }
}
port?.once('message', (value: unknown) => void next(demux(value)));
