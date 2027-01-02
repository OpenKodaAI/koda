/**
 * `pnpm catalogue:update` (L04 §5.3, R100; M2 breakdown §2.6, §6 Q4): downloads models.dev, keeps
 * the providers of the catalogue brand map (`src/contracts/providers/brands.ts`) and the fields the
 * Core reads, validates the result with the Core's schema, and writes `resources/catalogue.json.gz`, which is committed. Run by
 * hand, never in CI; CI validates the committed file offline (`src/core/catalogue/snapshot.test.ts`
 * parses it with the Core's own schema).
 *
 *   node --experimental-strip-types scripts/catalogue.ts                  # download and write
 *   node --experimental-strip-types scripts/catalogue.ts --from api.json  # build from a saved copy
 *
 * Runs without a build: Node built-ins, the brand table and, through a resolve hook, the Core's
 * own `parseModelsDev`, which must accept the filtered body before anything is written.
 * The download honours `HTTPS_PROXY` only where Node's `fetch` does; `--from` covers the rest.
 */
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import type * as ModelsDev from '../src/core/catalogue/models-dev.ts';
import type * as Brands from '../src/contracts/providers/brands.ts';

type ModelsDevModule = typeof ModelsDev;

const SRC = resolve(import.meta.dirname, '../src');

/**
 * Lets Node load the Core's own parser (`src/core/catalogue/models-dev.ts`) without a build: the
 * `@koda/contracts/*` alias maps to `src/contracts/*.ts`, and an extensionless relative import
 * inside `src/` gets `.ts` (or `/index.ts`). Nothing outside `src/` is redirected.
 */
registerHooks({
  resolve(specifier, context, nextResolve) {
    const tsFile = (base: string) =>
      [`${base}.ts`, resolve(base, 'index.ts')].find((candidate) => existsSync(candidate));
    if (specifier.startsWith('@koda/contracts/')) {
      const file = tsFile(resolve(SRC, 'contracts', specifier.slice('@koda/contracts/'.length)));
      if (file) return { url: pathToFileURL(file).href, shortCircuit: true };
    }
    const parent = context.parentURL;
    if (specifier.startsWith('.') && parent?.startsWith('file:')) {
      const from = fileURLToPath(parent);
      if (from.startsWith(SRC) && !/\.[cm]?[jt]s$/.test(specifier)) {
        const file = tsFile(resolve(from, '..', specifier));
        if (file) return { url: pathToFileURL(file).href, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  },
});

// After the hook: the brand table imports another file of the contracts.
const { BRANDS, CATALOGUE_URL, PROVIDER_BRANDS } =
  (await import('../src/contracts/providers/brands.ts')) as typeof Brands;

const ROOT = resolve(import.meta.dirname, '..');
const OUT = resolve(ROOT, 'resources/catalogue.json.gz');
/** L04 §5.3: the bundled snapshot's budget. */
const BUDGET_BYTES = 600 * 1024;
/** L04 §5.3 refresh cap; the script refuses anything larger too. */
const MAX_BODY_BYTES = 25 * 1024 * 1024;
/** L04 §5.4: max listed models per connection. */
const MAX_MODELS = 2_000;
/** models.dev `type` values a `ModelProfile.kind` can represent (L04 §2.6); others are dropped. */
const KINDS = new Set(['chat', 'embedding', 'transcription', 'speech']);
/** The model fields the Core maps (`src/core/catalogue/models-dev.ts`); everything else is dropped. */
const MODEL_FIELDS = [
  'id',
  'name',
  'description',
  'family',
  'type',
  'reasoning',
  'reasoning_options',
  'tool_call',
  'structured_output',
  'knowledge',
  'release_date',
  'modalities',
  'open_weights',
  'limit',
  'status',
  'cost',
] as const;

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function fail(message: string): never {
  process.stderr.write(`catalogue:update: ${message}\n`);
  process.exit(1);
}

async function source(): Promise<string> {
  const at = process.argv.indexOf('--from');
  if (at !== -1) {
    const path = process.argv[at + 1];
    if (!path) fail('--from needs a path');
    return readFile(resolve(path), 'utf8');
  }
  const response = await fetch(CATALOGUE_URL, { headers: { accept: 'application/json' } });
  if (!response.ok) fail(`${CATALOGUE_URL} answered ${response.status}`);
  return response.text();
}

function trimModel(model: Json): Json | undefined {
  const type = typeof model['type'] === 'string' ? model['type'] : 'chat';
  if (!KINDS.has(type)) return undefined;
  const out: Json = {};
  for (const field of MODEL_FIELDS) if (model[field] !== undefined) out[field] = model[field];
  if (typeof out['id'] !== 'string' || typeof out['name'] !== 'string') {
    fail(`a model without id or name: ${JSON.stringify(model).slice(0, 120)}`);
  }
  if (!isObject(out['limit']) || !isObject(out['modalities'])) {
    fail(`model ${String(out['id'])} has no limit or modalities`);
  }
  return out;
}

function filter(api: unknown): Json {
  if (!isObject(api)) fail('the body is not a JSON object');
  const wanted = PROVIDER_BRANDS.flatMap((brand) => {
    const id = BRANDS[brand].catalogueProvider;
    return id === null ? [] : [id];
  });
  const out: Json = {};
  for (const id of wanted) {
    const provider = api[id];
    if (provider === undefined) continue; // e.g. `ollama`: local-server data only (L04 §5.3)
    if (!isObject(provider) || !isObject(provider['models'])) fail(`provider ${id} has no models`);
    const models: Json = {};
    for (const [key, model] of Object.entries(provider['models'])) {
      if (!isObject(model)) fail(`${id}/${key} is not an object`);
      const trimmed = trimModel(model);
      if (trimmed) models[key] = trimmed;
    }
    if (Object.keys(models).length > MAX_MODELS) fail(`${id} lists more than ${MAX_MODELS} models`);
    out[id] = { id, name: provider['name'], models };
  }
  return out;
}

const text = await source();
if (Buffer.byteLength(text) > MAX_BODY_BYTES) fail('the body is larger than 25 MB');
const filtered = filter(JSON.parse(text));
// L04 §5.3: the Core's own schema decides; a body it would reject is never written.
const { parseModelsDev } = (await import('../src/core/catalogue/models-dev.ts')) as ModelsDevModule;
const parsed = parseModelsDev(filtered);
if (!parsed.ok) fail(`the Core's schema rejects the snapshot at ${parsed.detail}`);
const gz = gzipSync(Buffer.from(JSON.stringify(filtered)), { level: 9 });
if (gz.byteLength > BUDGET_BYTES)
  fail(`snapshot is ${gz.byteLength} bytes, over the 600 KB budget`);
await writeFile(OUT, gz);
const counts = Object.entries(filtered).map(
  ([id, p]) => `${id} ${Object.keys((p as { models: Json }).models).length}`,
);
process.stdout.write(`wrote ${OUT} (${gz.byteLength} bytes): ${counts.join(', ')}\n`);
process.stdout.write('next: pnpm test src/core/catalogue (validates it with the Core schema)\n');
