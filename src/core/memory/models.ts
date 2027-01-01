export type AssetSet = 'e5' | 'ocr';
export interface ModelFile {
  readonly name: string;
  readonly url: string;
  readonly bytes: number;
  readonly sha256: string;
}
export type ModelDownload = (
  url: string,
  maxBytes: number,
  signal: AbortSignal,
) => Promise<Uint8Array>;
export const MODEL_FILES = {
  e5: [
    {
      name: 'config.json',
      bytes: 658,
      sha256: 'cb99455288675345e1a4f411438d5d0adbba5fbd3a67ea4fb03c015433b996c1',
      url: 'https://huggingface.co/Xenova/multilingual-e5-small/resolve/761b726dd34fb83930e26aab4e9ac3899aa1fa78/config.json',
    },
    {
      name: 'onnx/model_quantized.onnx',
      bytes: 118308185,
      sha256: 'f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193',
      url: 'https://huggingface.co/Xenova/multilingual-e5-small/resolve/761b726dd34fb83930e26aab4e9ac3899aa1fa78/onnx/model_quantized.onnx',
    },
    {
      name: 'special_tokens_map.json',
      bytes: 167,
      sha256: 'd05497f1da52c5e09554c0cd874037a083e1dc1b9cfd48034d1c717f1afc07a7',
      url: 'https://huggingface.co/Xenova/multilingual-e5-small/resolve/761b726dd34fb83930e26aab4e9ac3899aa1fa78/special_tokens_map.json',
    },
    {
      name: 'tokenizer.json',
      bytes: 17082730,
      sha256: '0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39',
      url: 'https://huggingface.co/Xenova/multilingual-e5-small/resolve/761b726dd34fb83930e26aab4e9ac3899aa1fa78/tokenizer.json',
    },
    {
      name: 'tokenizer_config.json',
      bytes: 443,
      sha256: 'a1d6bc8734a6f635dc158508bef000f8e2e5a759c7d92f984b2c86e5ff53425b',
      url: 'https://huggingface.co/Xenova/multilingual-e5-small/resolve/761b726dd34fb83930e26aab4e9ac3899aa1fa78/tokenizer_config.json',
    },
  ],
  ocr: [
    {
      name: 'eng.traineddata',
      bytes: 4113088,
      sha256: '7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2',
      url: 'https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/87416418657359cb625c412a48b6e1d6d41c29bd/eng.traineddata',
    },
    {
      name: 'por.traineddata',
      bytes: 1982756,
      sha256: 'c4932b937207a9514b7514d518b931a99938c02a28a5a5a553f8599ed58b7deb',
      url: 'https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/87416418657359cb625c412a48b6e1d6d41c29bd/por.traineddata',
    },
  ],
} as const satisfies Record<AssetSet, readonly ModelFile[]>;
export const LOCAL_MODEL = 'intfloat/multilingual-e5-small@q8';
export const MODEL_REVISION = MODEL_FILES.e5[1].sha256;
export const MODEL_BYTES = { e5: total(MODEL_FILES.e5), ocr: total(MODEL_FILES.ocr) };
function total(files: readonly ModelFile[]) {
  return files.reduce((sum, f) => sum + f.bytes, 0);
}
