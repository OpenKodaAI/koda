/**
 * Packages that `out/renderer` holds already, or that only a browser loads. electron-builder takes
 * every production dependency along, and these are more than half of the archive. A test compares the
 * list with the imports of the processes that run from the package.
 */
export const RENDERER_ONLY = [
  '@fontsource-variable/inter',
  '@fontsource-variable/jetbrains-mono',
  '@lobehub/icons-static-svg',
  '@modelcontextprotocol/ext-apps',
  '@xterm/addon-fit',
  '@xterm/xterm',
  'class-variance-authority',
  'cmdk',
  'drizzle-orm',
  'i18next',
  'lucide-react',
  'motion',
  'qr',
  'radix-ui',
  'react-dom',
  'react-i18next',
  'react-markdown',
  'react-router',
  'shiki',
  'simple-icons',
  'tailwind-merge',
  'zustand',
] as const;
/** What only those bring, and the build of the embedder for a browser. */
const BROUGHT = [
  '@radix-ui/*',
  '@shikijs/*',
  'framer-motion',
  'motion-dom',
  'motion-utils',
  'onnxruntime-web',
];

/**
 * Builds of one package for other loaders. Koda is ESM, except for what it loads late (`onDemand` of
 * the kernel, R5501), and its OCR uses the LSTM engine alone.
 */
const OTHER_BUILDS = [
  '@huggingface/transformers/{src/**,dist/transformers.{js,web*,*min*}}',
  'better-sqlite3/{deps,src}/**',
  'exceljs/dist/**',
  'gpt-tokenizer/{data,dist,esm,src}/**',
  'linkedom/worker.js',
  'mammoth/mammoth.browser*',
  'mediabunny/{dist/bundles,src}/**',
  'node-pty/{deps,src,third_party}/**',
  'officeparser/dist/officeparser.browser*',
  // The same library twice. Its own name and what the module links to is `libonnxruntime.1.dylib`.
  'onnxruntime-node/bin/**/libonnxruntime.1.*.dylib',
  // `officeparser` takes `legacy/build`.
  'pdfjs-dist/{build,web,legacy/web}/**',
  'pdfjs-dist/**/*.min.mjs',
  'playwright-core/lib/vite/**',
  'tesseract.js-core/*.wasm.js',
  'tesseract.js-core/tesseract-core{,-simd,-relaxedsimd}.{js,wasm}',
  'zlibjs/bin/*.dev*',
];

/** Nothing reads these when the app runs. The files with a licence stay. */
const NEVER_READ = ['**/*.{map,ts,mts,cts,mdx,h}', '**/.env', '**/node_modules/ai/docs/**'];

export const LEFT_OUT: string[] = [
  ...[...RENDERER_ONLY, ...BROUGHT].map((name) => `!**/node_modules/${name}/**`),
  ...OTHER_BUILDS.map((files) => `!**/node_modules/${files}`),
  ...NEVER_READ.map((files) => `!${files}`),
];
