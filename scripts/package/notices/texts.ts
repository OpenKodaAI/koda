/**
 * Packages that come without the text of their licence, and those that hold software of others which
 * they do not name. Each text is the file of the project's own repository, kept in `texts/`. The
 * licence stands beside it, so a version with another licence stops the build.
 */
interface Text {
  licence: string;
  files: readonly string[];
}
const mit = (...files: string[]): Text => ({ licence: 'MIT', files });

/** For a package that has no text of its own. */
export const WITHOUT_TEXT: Readonly<Record<string, Text>> = {
  '@ai-sdk/*': { licence: 'Apache-2.0', files: ['ai-sdk'] },
  '@img/sharp-libvips-*': { licence: 'LGPL-3.0-or-later', files: ['libvips', 'lgpl-3.0'] },
  '@koromix/koffi-*': mit('koffi'),
  '@lobehub/icons-static-svg': mit('lobe-icons'),
  '@microsoft/copilot-sdk': mit('copilot-sdk'),
  '@napi-rs/canvas-*': mit('canvas', 'skia'),
  '@nodable/entities': mit('nodable'),
  '@tokenizer/token': mit('tokenizer-token'),
  '@xterm/*': mit('xterm'),
  'drizzle-orm': { licence: 'Apache-2.0', files: ['drizzle'] },
  'guid-typescript': { licence: 'ISC', files: ['guid-typescript'] },
  'lazy-val': mit('lazy-val'),
  'onnxruntime-common': mit('onnxruntime'),
  'onnxruntime-node': mit('onnxruntime', 'onnxruntime-third-party'),
  'onnxruntime-web': mit('onnxruntime', 'onnxruntime-third-party'),
  saxes: { licence: 'ISC', files: ['saxes'] },
  'sqlite-vec': { licence: 'MIT OR Apache-2.0', files: ['sqlite-vec'] },
  'sqlite-vec-*': { licence: 'MIT OR Apache-2.0', files: ['sqlite-vec'] },
  tr46: mit('tr46'),
};

/** Added to the text that the package has. */
export const HOLDS_MORE: Readonly<Record<string, readonly string[]>> = {
  '@img/sharp-wasm32': ['libvips', 'lgpl-3.0'],
  'better-sqlite3': ['sqlite'],
  '@vscode/ripgrep-*': ['ripgrep'],
  mediabunny: ['mediabunny'],
};
