/**
 * Whisper small of OpenAI (Apache 2.0) in ONNX with 8-bit weights, which `transformers` runs on the
 * processor. Of the models of this size that it can run, it is the one that hears Portuguese and
 * English best (L14 §5.5.1 has the comparison). Revision, sizes and hashes are pinned (R5931).
 */
export interface SpeechFile {
  readonly name: string;
  readonly bytes: number;
  readonly sha256: string;
}
export const SPEECH_HOST = 'huggingface.co';
export const SPEECH_NAME = 'Whisper small';
const REVISION = '36050c46d777d46dc4b5f43f6d90574fc38f8732';
export const speechUrl = (file: SpeechFile) =>
  `https://${SPEECH_HOST}/onnx-community/whisper-small/resolve/${REVISION}/${file.name}`;

export const SPEECH_FILES: readonly SpeechFile[] = [
  {
    name: 'config.json',
    bytes: 2227,
    sha256: '457854d452f17661e197d74aee12b8e74fb75ba30ebfaa7426d0d61ea1e08a18',
  },
  {
    name: 'generation_config.json',
    bytes: 3893,
    sha256: 'f538b28220c6a6d6f1af1458d4141cacb4ef4963df3de98a19490440c412ddf0',
  },
  {
    name: 'preprocessor_config.json',
    bytes: 339,
    sha256: 'a6a76d28c93edb273669eb9e0b0636a2bddbb1272c3261e47b7ca6dfdbac1b8d',
  },
  {
    name: 'tokenizer.json',
    bytes: 2480466,
    sha256: '27fc476bfe7f17299480be2273fc0608e4d5a99aba2ab5dec5374b4482d1a566',
  },
  {
    name: 'tokenizer_config.json',
    bytes: 282683,
    sha256: '2a4c4281cf9f51ac6ccc406fdc711a087afe6530f671fa7b80953edc498275ce',
  },
  {
    name: 'onnx/encoder_model_quantized.onnx',
    bytes: 92326160,
    sha256: 'a43a83f3c5361cd591cfa7c36f14b43cf7cb22f47a415cc14a8d557be800fa92',
  },
  {
    name: 'onnx/decoder_model_merged_quantized.onnx',
    bytes: 156750845,
    sha256: 'ec07c3cbb64172c39791e26ee870a65ac22b458c36722bfe2776b3dbf741e0c9',
  },
];
export const sizeOf = (files: readonly SpeechFile[]) => files.reduce((sum, f) => sum + f.bytes, 0);
