import { availableParallelism } from 'node:os';
import type { Tensor } from '@huggingface/transformers';
import { DICTATION_LANGUAGES } from '@koda/contracts/entities/voice';
import * as z from 'zod';

/** The ids that Whisper writes before its words: the language, the task, and "no times". */
const Prompt = z.object({
  decoder_start_token_id: z.int(),
  no_timestamps_token_id: z.int(),
  lang_to_id: z.record(z.string(), z.int()),
  task_to_id: z.object({ transcribe: z.int() }),
});
type Prompt = z.output<typeof Prompt>;

/**
 * What may come after `length` tokens, or null for anything. Without this the library takes English
 * for a recording whose language nobody named. Here the model finds it by itself, in the same pass
 * and among the languages that Koda offers, so Portuguese never turns into its neighbour Galician.
 */
export function allowedNext(prompt: Prompt, length: number, language?: string): number[] | null {
  if (length === 1)
    return (language === undefined ? [...DICTATION_LANGUAGES] : [language]).flatMap(
      (code) => prompt.lang_to_id[`<|${code}|>`] ?? [],
    );
  if (length === 2) return [prompt.task_to_id.transcribe];
  if (length === 3) return [prompt.no_timestamps_token_id];
  return null;
}

/** Leaves only `ids` in one row of scores. */
export function keepOnly(scores: Float32Array, ids: readonly number[]) {
  const kept = ids.map((id) => [id, scores[id] ?? 0] as const);
  scores.fill(Number.NEGATIVE_INFINITY);
  // The list of suppressed tokens of the model holds some of these.
  for (const [id, score] of kept) scores[id] = Number.isFinite(score) ? score : 0;
}

/** Windows of 30 seconds with an overlap, which the library puts together again. */
const WINDOW_SECONDS = 30;

/** Half of the processor at most: the agents work at the same time, and more of it gains little. */
const threads = () => Math.min(4, Math.max(1, Math.floor(availableParallelism() / 2)));

export async function loadWhisper(folder: { parent: string; name: string }) {
  const { env, pipeline, LogitsProcessor, LogitsProcessorList } =
    await import('@huggingface/transformers');
  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  env.useFSCache = false;
  env.useBrowserCache = false;
  env.useCustomCache = false;
  env.localModelPath = folder.parent;
  const recognise = await pipeline('automatic-speech-recognition', folder.name, {
    device: 'cpu',
    dtype: 'q8',
    local_files_only: true,
    session_options: {
      intraOpNumThreads: threads(),
      interOpNumThreads: 1,
      enableCpuMemArena: false,
      enableMemPattern: false,
    },
  });
  const prompt = Prompt.parse(recognise.model.generation_config);

  class Begin extends LogitsProcessor {
    constructor(private readonly language: string | undefined) {
      super();
    }
    override _call(ids: bigint[][], logits: Tensor) {
      // One row of scores for each window. All of them live in one array.
      const all: unknown = logits.data;
      if (!(all instanceof Float32Array)) return logits;
      const width = all.length / ids.length;
      ids.forEach((row, i) => {
        const next = allowedNext(prompt, row.length, this.language);
        if (next?.length) keepOnly(all.subarray(i * width, (i + 1) * width), next);
      });
      return logits;
    }
  }

  return async (samples: Float32Array, language: string | undefined) => {
    const begin = new LogitsProcessorList();
    begin.push(new Begin(language));
    const { text } = await recognise(samples, {
      chunk_length_s: WINDOW_SECONDS,
      ...{ decoder_input_ids: [prompt.decoder_start_token_id], logits_processor: begin },
    });
    return text.trim();
  };
}
