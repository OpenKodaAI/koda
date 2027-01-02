import type { LocalSpeech } from '@koda/contracts/entities/voice';
import type { WriteTx } from '../db';
import { inBackground, KodaError } from '../kernel';
import { sizeOf, SPEECH_HOST, SPEECH_NAME } from './model';
import type { LocalSpeechModule, SpeechDeps } from './ports';
import { deleteModel, installed, installModel } from './store';

export { createSpeechEngine } from './engine';
export { SPEECH_FILES, speechUrl } from './model';
export type * from './ports';

/** The yes of a person to the download. Deleting the model takes it back. */
const CONSENT = 'voice.modelAccepted';
const FIRST_RETRY_MS = 60_000;
const LAST_RETRY_MS = 3_600_000;

function problemOf(error: unknown): NonNullable<LocalSpeech['problem']> {
  if (error instanceof KodaError && error.code === 'embedding.integrity') return 'damaged';
  if (
    error instanceof Error &&
    'code' in error &&
    ['ENOSPC', 'EDQUOT'].includes(String(error.code))
  )
    return 'no-space';
  return 'network';
}

/** L14 §5.5.1: the speech model that runs on this computer. */
export function createLocalSpeech(d: SpeechDeps): LocalSpeechModule {
  const { cacheDir, files, db, meta } = d;
  const bytes = sizeOf(files);
  let state: LocalSpeech['state'] = 'absent';
  let problem: LocalSpeech['problem'];
  let received = 0;
  let delay = FIRST_RETRY_MS;
  let stopRetry: (() => void) | undefined;
  let active: { stop: AbortController; done: Promise<void> } | undefined;
  let removing = false;
  let closed = false;

  const accepted = () => meta.get(CONSENT) === true;
  const tell = (tx: WriteTx) =>
    d.feed.append(tx, [{ topic: 'voice', entityId: null, op: 'invalidate' }]);
  const changed = () =>
    inBackground(d.logger, 'the progress of the speech model', () => db.write(tell));

  function settle(next: LocalSpeech['state'], reason?: LocalSpeech['problem']) {
    state = next;
    problem = reason;
    if (next === 'ready') received = bytes;
  }

  function run() {
    if (closed || removing || active || state === 'ready' || !accepted()) return;
    stopRetry?.();
    const stop = new AbortController();
    settle('downloading');
    const done = installModel({
      cacheDir,
      files,
      part: d.part,
      signal: stop.signal,
      progress(value) {
        if (stop.signal.aborted || value === received) return;
        received = value;
        changed();
      },
    })
      .then(
        () => {
          if (stop.signal.aborted) return;
          delay = FIRST_RETRY_MS;
          settle('ready');
        },
        (error: unknown) => {
          if (stop.signal.aborted) return;
          settle('failed', problemOf(error));
          stopRetry = d.clock.setTimer(delay, run);
          delay = Math.min(LAST_RETRY_MS, delay * 2);
        },
      )
      .finally(() => {
        if (active?.stop === stop) active = undefined;
        if (!stop.signal.aborted) changed();
      });
    active = { stop, done };
  }

  async function halt() {
    stopRetry?.();
    stopRetry = undefined;
    const current = active;
    active = undefined;
    current?.stop.abort();
    await current?.done;
  }

  const ready = () => state === 'ready' && accepted();
  return {
    status: () => ({
      supported: d.supported,
      state,
      name: SPEECH_NAME,
      host: SPEECH_HOST,
      bytes,
      received: state === 'absent' ? 0 : received,
      ...(problem ? { problem } : {}),
    }),
    ready,
    async transcribe(wav, language, signal) {
      if (!ready()) throw new KodaError('voice.unavailable');
      try {
        return await d.engine.transcribe(wav, language, signal);
      } catch (error) {
        if (problemOf(error) !== 'damaged') throw error;
        // The bytes on the disk are not the model any more. The person agreed to it, so it comes again.
        await deleteModel(cacheDir, files);
        settle('absent');
        received = 0;
        run();
        changed();
        throw new KodaError('voice.unavailable');
      }
    },
    download({ principal }) {
      if (principal !== 'local-desktop') throw new KodaError('rpc.forbidden');
      if (!d.supported || closed) throw new KodaError('voice.unavailable');
      return db.write((tx) => {
        meta.set(tx, CONSENT, true);
        tx.afterCommit(run);
        return { value: { ok: true }, changeSeq: tell(tx) };
      });
    },
    async remove({ principal }) {
      if (principal !== 'local-desktop') throw new KodaError('rpc.forbidden');
      db.write((tx) => meta.set(tx, CONSENT, false));
      removing = true;
      try {
        await halt();
        await d.engine.release();
        await deleteModel(cacheDir, files);
      } finally {
        removing = false;
      }
      settle('absent');
      received = 0;
      delay = FIRST_RETRY_MS;
      // Somebody may have agreed again in the meantime.
      run();
      return db.write((tx) => ({ value: { ok: true as const }, changeSeq: tell(tx) }));
    },
    async start({ resume }) {
      if (!d.supported || closed || !accepted()) return;
      if (await installed(cacheDir, files)) settle('ready');
      else if (resume) run();
    },
    async idle() {
      await active?.done;
    },
    async close() {
      closed = true;
      await halt();
      await d.engine.close();
    },
  };
}
