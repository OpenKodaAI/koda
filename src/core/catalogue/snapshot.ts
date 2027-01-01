import { createHash } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import { KodaError } from '../kernel';
import { entriesOf, type CatalogueEntry } from './map-entry';
import { MAX_CATALOGUE_BYTES, parseModelsDev, type ParsedProvider } from './models-dev';

/**
 * Catalogue snapshots (L04 §2.4, §5.3): a models.dev body (the bundled subset or a fresh download)
 * decoded under the size cap, validated, and mapped to entries. What is stored is the gzip of the
 * validated providers only, so a stored body always re-parses.
 */

export interface ParsedSnapshot {
  entries: Map<string, CatalogueEntry>;
  /** gzip JSON of the validated providers (`catalogue_snapshots.body`). */
  body: Buffer;
  sha256: string;
}

const isGzip = (bytes: Uint8Array) => bytes[0] === 0x1f && bytes[1] === 0x8b;

function invalid(detail: string): KodaError {
  return new KodaError('provider.catalogue_invalid', { detail });
}

/** Bytes → JSON value, gzip or not, never past 25 MB decoded (L04 §5.3, §7). */
export function decodeBody(bytes: Uint8Array): unknown {
  if (bytes.byteLength > MAX_CATALOGUE_BYTES) throw invalid('body over 25 MB');
  let text: Buffer;
  try {
    text = isGzip(bytes)
      ? gunzipSync(bytes, { maxOutputLength: MAX_CATALOGUE_BYTES })
      : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  } catch {
    throw invalid('body does not decompress within 25 MB');
  }
  try {
    return JSON.parse(text.toString('utf8')) as unknown;
  } catch {
    throw invalid('body is not JSON');
  }
}

/** The stored form: only the validated providers, in the api.json shape. */
function encode(providers: readonly ParsedProvider[]): Buffer {
  const json: Record<string, { id: string; models: Record<string, unknown> }> = {};
  for (const provider of providers) {
    json[provider.id] = {
      id: provider.id,
      models: Object.fromEntries(provider.models.map((model) => [model.id, model])),
    };
  }
  return gzipSync(Buffer.from(JSON.stringify(json)));
}

/**
 * Parses and validates a body (L04 §5.3). Throws `provider.catalogue_invalid` (detail names paths,
 * never values) when it does not decode or fails the schema.
 */
export function parseSnapshot(bytes: Uint8Array): ParsedSnapshot {
  const outcome = parseModelsDev(decodeBody(bytes));
  if (!outcome.ok) throw invalid(outcome.detail);
  const body = encode(outcome.providers);
  return {
    entries: entriesOf(outcome.providers),
    body,
    sha256: createHash('sha256').update(body).digest('hex'),
  };
}
